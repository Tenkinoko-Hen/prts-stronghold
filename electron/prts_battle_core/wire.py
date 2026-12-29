# 青逝痕 Tenkinoko 制作
"""PC-CN V3_1 AutoChess framing and battle messages.\n\nLayouts follow the GameAssembly build CF7956BF88A61986… and the matching\nIL2CPP declarations. ServerNetMsgSerializer uses ByteArray\'s big-endian\nlength and ID, followed by the unchanged body.\n"""
from dataclasses import dataclass, field
import struct
from typing import NamedTuple
_HEADER = struct.Struct('!II')
_MAX_BODY = 131072
_BOSS_HIT_RATIOS = {7: 0.2, 8: 0.5, 9: 0.8}
_DOWN_FIXED = {320: 2, 332: 11}
_UP_FIXED = {315: 0, 317: 6, 319: 1, 321: 0, 323: 13, 325: 5, 331: 1, 335: 9, 337: 5, 369: 5}
_DOWN_MIN_BODY = {300: 52, 302: 33, 306: 4, 310: 2, 328: 5, 344: 2, 348: 10, 354: 11, 366: 7, 802: 24, **_DOWN_FIXED}
_UP_MIN_BODY = {303: 2, 311: 10, 313: 6, 339: 8, 341: 7, 367: 11, 371: 5, 809: 3, **_UP_FIXED}
_PHASES = {1: 'loading', 2: 'special_prep', 3: 'prep', 4: 'self', 5: 'assist', 6: 'boss', 7: 'settle', 8: 'end', 9: 'pause', 100: 'battle_wait', 101: 'boss_wait', 102: 'prep', 103: 'special_prep', 104: 'boss'}
_STATES = (*range(10), *range(100, 105))
class SpawnPreview(NamedTuple):
    enemy_type: int
    enemy_id: str
    action_index: int
    count: int
    round_number: int
class SpawnGroup(NamedTuple):
    player: int
    enemy_id: str
    action_index: int
    effect_id: int
    instances: tuple[int, ...]
class EscapedEnemy(NamedTuple):
    owner: int
    instance: int
    is_token: bool
    enemy_id: str
    is_special: bool
class WireError(ValueError):
    """A recognized message body contradicts the supported wire layout."""
    def __init__(self, reason: str, *, offset: int | None=None):
        super().__init__(reason)
        self.offset = offset
        self.roster = None
        self.scene_round = None
        self.scene_state = None


def find_downstream_phase(data: bytes, minimum_round: int = 1) -> tuple[int, int, str] | None:
    """Locate the first decodable 300/302 phase frame inside buffered downlink bytes."""
    offset = 4
    while (offset := data.find(b'\x00\x00\x01', offset)) != -1:
        start = offset - 4
        offset += 1
        if start + _HEADER.size > len(data):
            return None
        length, message_id = _HEADER.unpack_from(data, start)
        end = start + _HEADER.size + length
        if message_id not in (300, 302) or not (_DOWN_MIN_BODY[message_id] <= length <= _MAX_BODY) or end > len(data):
            continue
        try:
            event = decode_message(Message(message_id, data[start + _HEADER.size:end], 'down'))
        except WireError:
            continue
        if event and event['kind'] == 'phase' and max(1, minimum_round) <= event['round'] <= 15:
            return (start, event['round'], event['phase'])
    return None
@dataclass(frozen=True, slots=True)
class Message:
    message_id: int
    body: bytes
    direction: str
@dataclass
class _Stream:
    pending: bytearray = field(default_factory=bytearray)
    aligned: bool = False
class WireDecoder:
    """Read messages from the contiguous TCP byte streams of one connection."""
    def __init__(self):
        self._streams = {direction: _Stream() for direction in ['up', 'down']}
        self.scene_candidate_rejections = 0
    def reset(self, direction: str) -> None:
        self._streams[direction] = _Stream()
    def feed(self, direction: str, data: bytes) -> list[Message]:
        stream = self._streams[direction]
        pending = stream.pending
        pending.extend(data)
        anchor_ids = _UP_MIN_BODY if direction == "up" else _DOWN_MIN_BODY
        fixed = _UP_FIXED if direction == "up" else _DOWN_FIXED
        heartbeat = 1 if direction == "up" else 2
        messages = []
        offset = 0
        while len(pending) - offset >= _HEADER.size:
            length, message_id = _HEADER.unpack_from(pending, offset)
            start = offset + _HEADER.size
            end = start + length
            if (length > _MAX_BODY or not 0 < message_id < 65536
                    or (message_id in fixed and length != fixed[message_id])):
                stream.aligned = False
                offset += 1
                continue
            if not stream.aligned:
                is_heartbeat = message_id == heartbeat and length == 12
                minimum = anchor_ids.get(message_id)
                # 空正文不能单独证明流边界。
                if not length:
                    offset += 1
                    continue
                if not is_heartbeat and (minimum is None or length < minimum):
                    offset += 1
                    continue
                # 结算帧的首字节是实际回合。已经看见无效回合时，无需等齐声明长度。
                if (direction == "up" and message_id in (311, 313)
                        and start < len(pending) and not 1 <= pending[start] <= 15):
                    offset += 1
                    continue
                invalid_scene = direction == "down" and (
                    (message_id == 300 and start + 2 <= len(pending)
                     and int.from_bytes(pending[start:start + 2], "big") > length - 2)
                    or (message_id == 302 and (
                        (start + 3 <= len(pending) and (pending[start + 1] not in _STATES or pending[start + 2] > 15))
                        or (start + 13 <= len(pending) and int.from_bytes(pending[start + 11:start + 13], "big") > 4))))
                if invalid_scene:
                    self.scene_candidate_rejections += 1
                    offset += 1
                    continue
                if end > len(pending):
                    # 可能是真的分片；正文里的字节不能作为下一帧的边界。
                    break
                if not is_heartbeat:
                    candidate = Message(message_id, bytes(pending[start:end]), direction)
                    try:
                        if decode_message(candidate) is None:
                            offset += 1
                            continue
                    except WireError as exc:
                        # 开局 R0/R1 的 300 帧若已解出 roster 与任一种禁选信息，允许首帧对齐。
                        roster = exc.roster or {}
                        partial_opening = (
                            direction == "down" and message_id == 300
                            and bool(roster.get('banned_bonds') or roster.get('banned_units'))
                            and exc.scene_round in (None, 0, 1)
                        )
                        if not partial_opening:
                            if direction == "down" and message_id in (300, 302):
                                self.scene_candidate_rejections += 1
                            offset += 1
                            continue
                stream.aligned = True
            if end > len(pending):
                break
            messages.append(Message(message_id, bytes(pending[start:end]), direction))
            offset = end
        del pending[:offset]
        return messages

class _Reader:
    def __init__(self, body: bytes):
        self.body = body
        self.offset = 0
    def take(self, size: int) -> bytes:
        start = self.offset
        end = start + size
        if end > len(self.body):
            raise WireError('message body ended before its declared fields', offset=start)
        else:
            self.offset = end
            return self.body[start:self.offset]
    def read(self, fmt: str) -> tuple:
        return struct.unpack('!' + fmt, self.take(struct.calcsize('!' + fmt)))
    def count(self) -> int:
        start = self.offset
        count, = self.read('H')
        if count > len(self.body) - self.offset:
            raise WireError('collection length exceeds remaining message body', offset=start)
        else:
            return count
    def string(self) -> str:
        return self.take(self.count()).decode('utf-8', errors='replace')
    def ints(self) -> tuple[int, ...]:
        return self.read(f'{self.count()}i')
    def boolean(self) -> bool:
        value, = self.read('B')
        return bool(value)
    def finish(self) -> None:
        if self.offset != len(self.body):
            raise WireError('unread bytes after the last message field', offset=self.offset)
_CHAR_CHESS = (4, ('list', (4,)), 5)
_EQUIP_OR_TRAP = (6,)
_POSITION_UNIT = (10,)
_BOND = (7,)
_SP_PREPARE_SLOT = ('str', 2)
_DEPLOYMENT_PRE_BONDS = (('list', _CHAR_CHESS), ('list', _EQUIP_OR_TRAP), ('list', _EQUIP_OR_TRAP), ('list', _POSITION_UNIT))
_DEPLOYMENT = (1, *_DEPLOYMENT_PRE_BONDS, ('list', _BOND))
_PREPARATION_BEFORE_ENEMIES = (7, ('list', (5,)), 1, *_DEPLOYMENT[1:], ('list', (('list', _SP_PREPARE_SLOT), 'str')), 1)
_SP_PREPARATION = (('list', _SP_PREPARE_SLOT), ('list', (2,)), 'str', 10)
_SQUAD_SLOT = ('str', 'str', 'str', 'str', 'str', 'str', 3, ('list', ('str',)), 1)
_CHAR_BATTLE_STATUS = (7,)
def _skip(reader: _Reader, fields: tuple) -> None:
    for field in fields:
        if isinstance(field, int):
            reader.take(field)
        else:
            if field == 'str':
                reader.take(reader.count())
            else:
                _, child = field
                count = reader.count()
                if len(child) == 1 and isinstance(child[0], int):
                    reader.take(count * child[0])
                else:
                    for _ in range(count):
                        _skip(reader, child)
def _runtime(reader: _Reader) -> tuple[dict[int, int], dict[int, dict]]:
    """AutoChessBattlePlayerRuntimeInfo list: Boss damage, and HP with the finish flag, per seat."""
    damage, status = ({}, {})
    count = reader.count()
    if count > 4:
        raise WireError('player runtime list exceeds four slots')
    else:
        for _ in range(count):
            uid, finished, connection, shop_lv, hp, state, streak, unchanged, changed, boss = reader.read('BBBBhBBBBi')
            damage[uid] = boss
            status[uid] = {'hp': hp, 'finished': bool(finished), 'connection': connection, 'state': state,
                           'shop_lv': shop_lv, 'streak': streak, 'hp_unchanged_streak': unchanged,
                           'hp_changed_streak': changed}
        return (damage, status)
def _spawn_preview(reader: _Reader) -> SpawnPreview:
    enemy_type, = reader.read('B')
    enemy_id = reader.string()
    action_index, count, number = reader.read('bBB')
    return SpawnPreview(enemy_type, enemy_id, action_index, count, number)
def _spawn_group(reader: _Reader, player: int) -> SpawnGroup:
    enemy_id = reader.string()
    action_index, effect_id = reader.read('bi')
    return SpawnGroup(player, enemy_id, action_index, effect_id, reader.ints())
def _spawn_groups(reader: _Reader) -> tuple[SpawnGroup, ...]:
    groups = []
    for _ in range(reader.count()):
        player, = reader.read('B')
        groups.extend((_spawn_group(reader, player) for _ in range(reader.count())))
    return tuple(groups)
def _escaped_enemy(reader: _Reader) -> EscapedEnemy:
    owner, = reader.read('B')
    enemy_id = reader.string()
    inst_id, = reader.read('i')
    return EscapedEnemy(owner, inst_id, reader.boolean(), enemy_id, reader.boolean())
def _special_effects(reader: _Reader) -> tuple[tuple[str, int], ...]:
    return tuple(((reader.string(), reader.read('i')[0]) for _ in range(reader.count())))
def _preparation(reader: _Reader, shops=None) -> tuple:
    player, hp, number = reader.read('BhB')
    level, coin, upgrade_cost, refresh_cost, goods_type, free_refresh_cnt, special = reader.read('7B')
    goods = [dict(zip(('slot', 'price', 'chess_id', 'frozen'), reader.read('BBHB'))) for _ in range(reader.count())]
    sequence, = reader.read('B')
    pieces = {}
    piece_equips = {}
    for _ in range(reader.count()):
        inst, = reader.read('i')
        attached = [int(x) for x in reader.ints()]
        if attached:
            piece_equips[inst] = attached
        pieces[inst] = reader.read('HBBB')[0]
    equips = {}
    for _ in range(reader.count()):
        inst, chess_ident = reader.read('iH')
        equips[inst] = chess_ident
    traps = {}
    for _ in range(reader.count()):
        inst, chess_ident = reader.read('iH')
        traps[inst] = chess_ident
    positions = {}
    pos_meta = {}
    for _ in range(reader.count()):
        inst, position, b0, b1 = reader.read('iiBB')
        positions[inst] = position
        pos_meta[inst] = (int(b0), int(b1))
    bonds = [reader.take(7) for _ in range(reader.count())]
    _skip(reader, _PREPARATION_BEFORE_ENEMIES[(-2):])
    enemies = []
    prep_enemies = []
    for _ in range(reader.count()):
        effect, = reader.read('i')
        enemy_id = reader.string()
        count, inst_id, bounty = reader.read('BiB')
        enemies.append((effect, enemy_id, count))
        prep_enemies.append(dict(effect_id=effect, enemy_id=enemy_id, inst_id=inst_id, bounty=bounty))
    reader.take(3 * reader.count())
    spent_total, = reader.read('B')
    display_params = {}
    for _ in range(reader.count()):
        reader.take(5)
        key = reader.string()
        size = reader.count()
        if key == 'value_target' and size == 2:
            display_params[key] = list(reader.read('ii'))
        else:
            reader.take(4 * size)
    effects = _special_effects(reader)
    skill_id = reader.string()
    active, cost, used, limit, available, cur, target = reader.read('BBBBBii')
    if shops is not None:
        shops.append(dict(
            seat=player,
            hp=hp, upgrade_cost=upgrade_cost, refresh_cost=refresh_cost, spent_total=spent_total,
            enemies=prep_enemies, display_params=display_params,
            round=number,
            shop_level=level,
            refresh_seq=sequence,
            shop=goods,
            pieces=pieces,
            piece_equips=piece_equips,
            equips=equips,
            traps=traps,
            positions=positions,
            pos_meta=pos_meta,
            effects=effects,
            goods_type=goods_type,
            special_refresh=special,
            skill_id=skill_id, coin=coin, free_refresh_cnt=free_refresh_cnt,
            skill_status=dict(is_active=bool(active), cost=cost, used_count=used, limited_count=limit,
                              available_round=available, unlock_cur=cur, unlock_tar=target),
            raw_bonds=[bond.hex() for bond in bonds],
            miracle_inactive=[bond.hex() for bond in bonds if bond[5] == 17] == ['00000000001100'],
        ))
    return (player, hp, number, tuple(enemies), effects)
def _boss_round(reader: _Reader) -> dict:
    hidden = reader.boolean()
    boss_id = reader.string()
    reader.take(2)
    groups = {}
    for _ in range(reader.count()):
        group, = reader.read('B')
        groups[group] = tuple(reader.take(reader.count()))
    return {'id': boss_id, 'hidden': hidden, 'group_sizes': [
        {'group': group, 'players': len(players), 'seats': [s for s in players if 1 <= s <= 4]}
        for group, players in sorted(groups.items())]}
def _scene_header(reader: _Reader) -> tuple[int, int, int]:
    _, state, round_number, deadline = reader.read('bBBq')
    if round_number > 15:
        raise WireError('scene round out of range')
    if state not in _STATES:
        raise WireError('unknown scene state')
    return (state, round_number, deadline)


def _deployment_bonds(reader: _Reader) -> tuple[int, list[str]]:
    seat, = reader.read('B')
    _skip(reader, _DEPLOYMENT_PRE_BONDS)
    bonds = [reader.take(7).hex() for _ in range(reader.count())]
    return seat, bonds


def _scene(reader: _Reader, header: tuple[int, int, int] | None = None) -> dict:
    state, round_number, deadline = header if header is not None else _scene_header(reader)
    runtime, player_status = _runtime(reader)
    spawn_preview = tuple((_spawn_preview(reader) for _ in range(reader.count())))
    _skip(reader, (('list', _SP_PREPARATION),))
    shops = []
    preparations = tuple((_preparation(reader, shops) for _ in range(reader.count())))
    boss_rounds = tuple((_boss_round(reader) for _ in range(reader.count())))
    spawn_groups = _spawn_groups(reader)
    escaped_enemies = None
    scene_bonds: dict[int, list[str]] = {}
    earlier_deployments = []
    for _ in range(reader.count()):
        escaped_enemies = tuple((_escaped_enemy(reader) for _ in range(reader.count())))
        for _ in range(reader.count()):
            seat, bonds = _deployment_bonds(reader)
            _skip(reader, (('list', _CHAR_BATTLE_STATUS),))
            if seat in range(1, 5) and bonds:
                if seat in scene_bonds:
                    earlier_deployments.append((seat, scene_bonds[seat]))
                scene_bonds[seat] = bonds
    boss_hp = None
    boss_spawns = []
    for _ in range(reader.count()):
        _, boss_hp, _ = reader.read('Bih')
        boss_spawns.extend((_spawn_group(reader, reader.read('B')[0]) for _ in range(reader.count())))
        for _ in range(reader.count()):
            seat, bonds = _deployment_bonds(reader)
            if seat in range(1, 5) and bonds:
                if seat in scene_bonds:
                    earlier_deployments.append((seat, scene_bonds[seat]))
                scene_bonds[seat] = bonds
    last_hp_cost = dict((reader.read('Bh') for _ in range(reader.count())))
    boss_record_rounds = []
    defeated_boss_rounds = []
    boss_records_raw = []
    for _ in range(reader.count()):
        reader.take(1)
        for _ in range(reader.count()):
            reader.take(reader.count())
            defeated = reader.boolean()
            is_hidden = reader.boolean()
            boss_records_raw.append((is_hidden, defeated))
            boss_round = 15 if is_hidden else 14
            boss_record_rounds.append(boss_round)
            if defeated:
                defeated_boss_rounds.append(boss_round)
    global_effects = _special_effects(reader)
    if escaped_enemies is None:
        escaped_enemies_tuples = None
        escaped_players = None
    else:
        escaped_enemies_tuples = tuple((enemy.owner, enemy.instance, enemy.is_token) for enemy in escaped_enemies)
        escaped_players = tuple(enemy.owner for enemy in escaped_enemies)
    return {
        'kind': 'phase', 'force_end_ts': deadline if deadline > 0 else None,
        'round': round_number,
        'state': state,
        'phase': _PHASES.get(state, 'other'),
        'runtime': runtime,
        'player_status': player_status,
        'last_hp_cost': last_hp_cost,
        'boss_record_rounds': tuple(boss_record_rounds),
        'defeated_boss_rounds': tuple(defeated_boss_rounds),
        'boss_records_raw': tuple(boss_records_raw),
        'boss_hp': boss_hp,
        'spawn_preview': spawn_preview,
        'preparations': preparations,
        'global_effects': global_effects,
        'shops': shops,
        'scene_bonds': scene_bonds,
        'earlier_deployments': earlier_deployments,
        'boss_plan': next((plan for plan in boss_rounds if plan['hidden'] == (round_number == 15)), boss_rounds[0] if boss_rounds else None),
        'boss_plans': boss_rounds,
        'spawn_groups': spawn_groups,
        'boss_spawns': tuple(boss_spawns),
        'escaped_details': escaped_enemies,
        'escaped_enemies': escaped_enemies_tuples,
        'escaped_players': escaped_players,
    }


def _roster(reader: _Reader) -> dict:
    mode_id = reader.string()
    stage_id = reader.string()
    boss_id = reader.string()
    hidden_boss_id = reader.string()
    stage_seed, = reader.read('i')
    self_uid, = reader.read('B')
    banned_bonds = tuple(reader.string() for _ in range(reader.count()))
    players = {}
    accounts = {}
    squads = {}
    band_ids = {}
    banned_units = {}
    count = reader.count()
    if count > 4:
        raise WireError('player roster exceeds four slots')
    for _ in range(count):
        account = reader.take(reader.count())
        uid, = reader.read('b')
        if not 1 <= uid <= 4 or uid in players:
            raise WireError('invalid player roster seat', offset=reader.offset)
        slots = []
        for _ in range(reader.count()):
            chess_id = reader.string()
            char_id = reader.string()
            tmpl_id = reader.string()
            cultivate_id = reader.string()
            uniequip_id = reader.string()
            skin_id = reader.string()
            slot_type, potential_rank, raw_skill_index = reader.read('BBB')
            skill_index = raw_skill_index + 1 if 0 <= raw_skill_index <= 2 else 0
            potential = potential_rank + 1 if 0 <= potential_rank <= 5 else 0
            bonds = tuple(reader.string() for _ in range(reader.count()))
            slots.append(dict(
                chess_id=chess_id,
                char_id=char_id,
                tmpl_id=tmpl_id,
                cultivate_id=cultivate_id,
                uniequip_id=uniequip_id,
                skin_id=skin_id,
                slot_type=slot_type,
                potential=potential,
                skill_index=skill_index,
                bonds=bonds,
                is_banned=reader.boolean(),
            ))
        squads[uid] = slots
        band_ids[uid] = reader.string()
        players[uid] = reader.string()
        accounts[uid] = account
        _skip(reader, ('str', 'str', 'str', 'str', 'str', 5, 'str', 1, 'str'))
        banned_units[uid] = [
            dict(bond_id=reader.string(), chess_identifiers=[reader.read('h')[0] for _ in range(reader.count())])
            for _ in range(reader.count())
        ]
    return dict(
        players=players, accounts=accounts, self_uid=self_uid, stage_id=stage_id,
        stage_seed=stage_seed, mode_id=mode_id, boss_id=boss_id,
        hidden_boss_id=hidden_boss_id, banned_bonds=banned_bonds,
        squads=squads, banned_units=banned_units, band_ids=band_ids,
    )


def _full_state(reader: _Reader) -> dict:
    roster = _roster(reader)
    header = None
    try:
        header = _scene_header(reader)
        scene = _scene(reader, header)
        scene['enemy_types'] = tuple(reader.string() for _ in range(reader.count()))
        reader.finish()
    except WireError as exc:
        exc.roster = roster
        if header is not None:
            exc.scene_state = header[0]
            exc.scene_round = header[1]
        raise
    scene.update(roster)
    return scene
def _actions(reader: _Reader) -> tuple[tuple[int, tuple[int, ...]], ...]:
    actions = []
    for _ in range(reader.count()):
        op, = reader.read('B')
        actions.append((op, reader.ints()))
    return tuple(actions)
def _down_step(reader: _Reader, durations: dict) -> tuple:
    seq, duration = reader.read('ii')
    durations[seq] = duration
    return (seq, _actions(reader))
def _help_finish(reader: _Reader) -> dict:
    round_number, = reader.read('B')
    if not 1 <= round_number <= 15:
        raise WireError('help result round out of range')
    rejoin = reader.boolean()
    escaped_enemies = tuple(_escaped_enemy(reader) for _ in range(reader.count()))
    kills = []
    attackers = []
    kill_details = []
    for _ in range(reader.count()):
        player, = reader.read('B')
        enemy = _escaped_enemy(reader)
        attacker, source = reader.read('iB')
        attackers.append((enemy.instance, enemy.is_token, player, attacker, source))
        kills.append((enemy.instance, enemy.is_token, player, enemy.owner, enemy.enemy_id))
        kill_details.append((enemy.instance, enemy.is_token, player, enemy.owner, enemy.enemy_id, enemy.is_special, attacker, source))
    return {'kind': 'help_finish', 'round': round_number, 'kills': tuple(kills),
            'escaped_enemies': escaped_enemies, 'from_rejoin': rejoin, 'kill_attackers': tuple(attackers),
            'kill_details': tuple(kill_details)}
def _team_status(reader: _Reader) -> dict:
    reader.read('qBH')
    mode_id = reader.string()
    reader.string()
    for _ in range(reader.count()):
        reader.string()
    reader.string()
    count = reader.count()
    if count > 8:
        raise WireError('team exceeds eight players')
    units = {}
    bands = []
    for _ in range(count):
        for _ in range(7):
            reader.string()
        reader.take(1)
        reader.string()
        reader.take(1)
        for _ in range(reader.count()):
            reader.string()
        bands.append(reader.string())
        current = reader.read('iBBiiBB')[-1]
        selected = fallback = None
        for _ in range(reader.count()):
            option, = reader.read('B')
            rows = []
            for _ in range(reader.count()):
                bond = reader.string()
                rows.append((bond, [reader.read('H')[0] for _ in range(reader.count())]))
            if rows and fallback is None:
                fallback = rows
            if rows and option == current and selected is None:
                selected = rows
        reader.take(reader.count() * 2)
        for bond, identifiers in selected or fallback or ():
            bucket = units.setdefault(bond, {})
            bucket.update(dict.fromkeys(identifiers))
    tail_bands = []
    if len(reader.body) - reader.offset >= 21:
        _skip(reader, ('str', 'str', 'str', 9, 'str'))
        for _ in range(reader.count()):
            reader.take(reader.count())
            tail_bands.append(reader.string())
            reader.take(4)
    return dict(kind='team_status', mode_id=mode_id, team_bands=bands, tail_bands=tail_bands,
                banned_bonds=[b for b in units if b],
                banned_units=[dict(bond_id=b, chess_identifiers=list(ids)) for b, ids in units.items()])


def decode_message(message: Message) -> dict | None:
    """Decode battle messages needed by the statistics model."""
    message_id = message.message_id
    reader = _Reader(message.body)
    if message.direction == 'down':
        if message_id == 802:
            return _team_status(reader)
        if message_id == 300:
            result = _full_state(reader)
        elif message_id == 302:
            result = _scene(reader)
        elif message_id == 306 or (message_id == 354 and message.body[4:7] == b'\x00\x00\x01'):
            if message_id == 354:
                req_seq, = reader.read('i')
                reader.take(3)
            shops = []
            result = {'kind': 'preparation' if message_id == 306 else 'shop_purchase_result',
                      'preparation': _preparation(reader, shops), 'shops': shops}
            if message_id == 354:
                result['req_seq'] = req_seq
        elif message_id in (320, 332):
            seat, value = reader.read('BB')
            if seat not in range(1, 5):
                raise WireError('invalid decision seat')
            if message_id == 320:
                result = dict(kind='shop_lock_result', seat=seat, locked=value)
            else:
                time, order = reader.read('qB')
                result = dict(kind='choice_result', seat=seat, option=value, time=time, order=order)
        elif message_id == 310:
            runtime, player_status = _runtime(reader)
            result = {'kind': 'runtime', 'runtime': runtime, 'player_status': player_status}
        elif message_id == 328:
            seat, = reader.read('B')
            if not 1 <= seat <= 4:
                raise WireError('board seat out of range')
            positions, pos_meta = {}, {}
            for _ in range(reader.count()):
                inst, pos, b0, b1 = reader.read('iiBB')
                positions[inst], pos_meta[inst] = pos, (b0, b1)
            result = {'kind': 'board_position', 'seat': seat, 'positions': positions,
                      'pos_meta': pos_meta, 'raw_bonds': [reader.take(7).hex() for _ in range(reader.count())]}
        elif message_id in (344, 348):
            durations = {}
            count = reader.count() if message_id == 344 else 1
            result = {'kind': 'step', 'steps': tuple(_down_step(reader, durations) for _ in range(count)),
                      'step_durations': durations}
        elif message_id == 366:
            uid, code = reader.read('Bh')
            if uid not in range(1, 5):
                return None
            if code in _BOSS_HIT_RATIOS:
                _skip(reader, (('list', ('str',)), ('list', (4,))))
                result = {'kind': 'boss_ratio', 'uid': uid, 'ratio': _BOSS_HIT_RATIOS[code]}
            elif code in (1, 2):
                args = tuple(reader.string() for _ in range(reader.count()))
                _skip(reader, (('list', (4,)),))
                result = {'kind': 'broadcast_milestone', 'uid': uid, 'code': code, 'args': args}
            else:
                return None
        else:
            return None
    elif message.direction == 'up':
        if message_id == 315:
            result = {'kind': 'shop_refresh'}
        elif message_id == 317:
            req_seq, slot, free = reader.read('iBB')
            result = dict(kind='shop_purchase', req_seq=req_seq, slot=slot, free=free)
        elif message_id == 319:
            result = dict(kind='shop_lock', locked=reader.read('B')[0])
        elif message_id == 321:
            result = dict(kind='shop_upgrade')
        elif message_id == 323:
            target, equip, flag, extra = reader.read('iiBi')
            result = dict(kind='shop_equip', target_inst=target, equip_inst=equip, flag=flag, extra=extra)
        elif message_id == 325:
            sell, flag = reader.read('iB')
            result = dict(kind='shop_sell', sell_inst=sell, flag=flag)
        elif message_id == 331:
            result = dict(kind='choice', option=reader.read('B')[0])
        elif message_id == 809:
            result = dict(kind='choose_band', flag=reader.read('B')[0], band_id=reader.string())
        elif message_id == 376:
            reader.take(len(message.body))
            result = {'kind': 'shop_skill'}
        elif message_id == 303:
            result = {'kind': 'spawn_plan', 'previews': tuple(_spawn_preview(reader) for _ in range(reader.count())),
                      'message_id': message_id}
        elif message_id == 311:
            number, = reader.read('B')
            rejoin = reader.boolean()
            escaped, tokens = reader.ints(), reader.ints()
            result = {'kind': 'self_finish', 'round': number, 'escaped_count': len(escaped) + len(tokens),
                      'from_rejoin': rejoin, 'escaped_ids': escaped, 'escaped_token_ids': tokens,
                      'killed_records': tuple(reader.read('iiB') for _ in range(reader.count())),
                      'char_status': tuple(reader.read('iBBB') for _ in range(reader.count()))}
        elif message_id == 313:
            result = _help_finish(reader)
        elif message_id == 335:
            enemy, attacker, source = reader.read('iiB')
            if enemy <= 0 or source > 32:
                raise WireError('invalid self kill')
            result = {'kind': 'self_kill', 'enemy_inst_id': enemy, 'attacker_inst_id': attacker, 'damage_src': source}
        elif message_id in (337, 369):
            enemy, token = reader.read('iB')
            if enemy <= 0 or token not in (0, 1):
                raise WireError('invalid escape')
            result = {'kind': 'self_escape' if message_id == 337 else 'help_escape',
                      'enemy_inst_id': enemy, 'is_token': bool(token)}
        elif message_id == 339:
            inst, seq, count = reader.read('iHH')
            if count > 64:
                raise WireError('too many bond updates')
            result = dict(kind='bond_stack', source_inst_id=inst, req_seq=seq,
                          updates=[reader.read('BBHH') for _ in range(count)])
        elif message_id == 341:
            seq, uid = reader.read('iB')
            result = {'kind': 'step', 'steps': ((seq, _actions(reader)),), 'uid': uid, 'uplink': True}
        elif message_id == 367:
            inst_id, = reader.read('i')
            token = reader.boolean()
            player, attacker, source = reader.read('BiB')
            result = {'kind': 'help_kill', 'enemy_inst_id': inst_id, 'is_token': token, 'credited_uid': player,
                      'attacker_inst_id': attacker, 'damage_src': source}
        elif message_id == 371:
            number, = reader.read('B')
            if not 1 <= number <= 15:
                raise WireError('battle info round out of range')
            result = {'kind': 'self_battle_info', 'round': number,
                      'char_status': tuple(reader.read('iBBB') for _ in range(reader.count())),
                      'char_info': tuple(reader.read('iii') for _ in range(reader.count()))}
        else:
            return None
    else:
        raise WireError('unknown message direction')
    reader.finish()
    return result
