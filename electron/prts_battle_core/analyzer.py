# 青逝痕 Tenkinoko 制作
"""Local battle stream analyzer for PRTS Stronghold.

The Windows capture adapter, UI, shop upload, and report persistence are separate.
"""
from collections import Counter
from dataclasses import dataclass, field
from itertools import count
from .stats import BOSS_ROUNDS, MAX_UPLINK_HIT_DAMAGE, MatchStats
from .tcp import TcpStream
from .wire import WireDecoder, WireError, decode_message, find_downstream_phase

# 给乱序段留出补齐时间，之后仍须有对端的累计 ACK 才跳过缺口。
_GAP_GRACE = 0.5

@dataclass
class Connection:
    generation: int
    streams: dict = field(default_factory=lambda: {'up': TcpStream(), 'down': TcpStream()})
    decoder: WireDecoder = field(default_factory=WireDecoder)
    initial_syn: int | None = None
    closed: bool = False
    client_finished: bool = False
    model: MatchStats = field(default_factory=MatchStats)
    player: int | None = None
    match_key: tuple | None = None
    serial: int | None = None
    boss_round: int | None = None
    local_finishes: dict = field(default_factory=dict)
    last_phase: tuple[int, str] | None = None
    provisional_phase: tuple[int, str] | None = None
    phase_broken: bool = False
    trace_scene_ended: bool = False
    last_state: int | None = None
    pending_plan: tuple | None = None
    ambiguous_plan: tuple | None = None
    tcp_gap_details: dict[str, dict] = field(default_factory=dict)
    shop_states: dict = field(default_factory=dict)
    shop_pending: tuple | None = None
    npcap: bool = False

    def explicitly_ended(self) -> bool:
        return (self.trace_scene_ended or (self.last_phase is not None and self.last_phase[1] == 'end')
                or self.model.player_conn_states.get(self.player) == 3)

    def in_progress(self) -> bool:
        return ((self.match_key is not None or bool(self.model.rounds))
                and not self.closed and not self.client_finished and not self.explicitly_ended())

    def excludes_known_match(self, match_key: tuple | None, ended_matches: set[tuple]) -> bool:
        # 仅断流的旧局可以凭正式身份重连；明确离局后不能再抢回新草稿。
        return (match_key is not None and match_key != self.match_key
                and (self.match_key is not None or (0 in self.model.banned_units and match_key in ended_matches)))


@dataclass
class PendingTeam:
    match_key: tuple | None
    serial: int | None
    round_number: int
    event: dict


def accepts_team_bans(team_mode: str, scene: dict) -> bool:
    mode = scene.get('mode_id', '')
    return (mode != 'mode_solo_stage' and not mode.startswith(('mode_training_', 'mode_single_'))
            and (not mode or not team_mode or mode == team_mode)
            and not scene.get('banned_bonds') and not any(scene.get('banned_units', {}).values()))


class Analyzer:
    def __init__(self, shop_recorder=None, *, checkpoint=None):
        self.shop_recorder = shop_recorder
        self.checkpoint = checkpoint
        self.wire_ordinal = 0
        self.connections = {}
        self.connection_generations = count(1)
        self.current: tuple[tuple, Connection] | None = None
        self.pending_team: PendingTeam | None = None
        self.matches: dict[tuple, tuple[MatchStats, int | None, int]] = {}
        self.ended_matches: set[tuple] = set()
        self.match_serial = 0
        self.packet_count = 0
        self.message_count = 0
        self.parse_errors = 0
        self.parse_error_details = {}
        self.reassembly_errors = 0
        self.unknown = Counter()
        self.report_events = Counter()
        self.boss_events = Counter()
        self.scene_candidate_rejections = 0
        self.tcp_gap_resumes = 0
        self.plan_303_transferred = 0
        self.plan_303_rollover_blocked = 0

    @property
    def waiting_streams(self) -> int:
        return sum(bool(stream.pending) for conn in self.connections.values()
                   if not self._superseded(conn) for stream in conn.streams.values())

    def _superseded(self, conn: Connection) -> bool:
        match = self.matches.get(conn.match_key) if conn.match_key is not None else None
        return match is not None and match[2] > conn.generation

    def accept(self, segment, direction):
        self.packet_count += 1
        client, server = (segment.src, segment.dst) if direction == 'up' else (segment.dst, segment.src)
        key = (client, server)
        conn = self.connections.get(key)
        has_data = segment.payload or segment.syn or segment.fin or segment.rst
        if conn is None and not has_data:
            return
        fresh_syn = direction == 'up' and segment.syn and not segment.ack
        if conn is None or (fresh_syn and conn.initial_syn != segment.seq):
            if conn is not None:
                conn.closed = True
                if self.current and self.current[1] is conn:
                    self.pending_team = None
            conn = Connection(next(self.connection_generations))
            self.connections[key] = conn
        if fresh_syn:
            conn.initial_syn = segment.seq
        if self.checkpoint:
            if not self.checkpoint.observe_segment(key, conn, segment, direction):
                return
            if segment.payload:
                conn.npcap = segment.npcap
        ack_sequence = getattr(segment, 'ack_sequence', None)
        if ack_sequence is not None and not (segment.syn or segment.rst):
            conn.streams['down' if direction == 'up' else 'up'].acknowledge(ack_sequence)
        if not has_data:
            return
        stream = conn.streams[direction]
        previous_seq = stream.next_seq
        try:
            data = stream.feed(segment.seq, segment.payload, syn=segment.syn)
        except ValueError:
            conn.shop_pending = None
            conn.shop_states.clear()
            if not self._superseded(conn):
                conn.model.ledger.interrupt()
                conn.model.interrupt_boss_timeline()
            self.reassembly_errors += 1
            gap = conn.tcp_gap_details.get(direction)
            if gap and gap['status'] == 'waiting':
                gap['status'] = 'reset'
            conn.streams[direction] = TcpStream()
            conn.decoder.reset(direction)
            if direction == 'down' and not self._superseded(conn):
                self._invalidate_phase(conn)
            return
        self._note_gap(conn, direction, previous_seq, segment.time)
        self._consume(conn, key, direction, data, timestamp=segment.time)
        if direction == 'up' and segment.fin:
            conn.client_finished = True
        if segment.rst or (direction == 'down' and segment.fin):
            conn.closed = True
        if conn.closed or conn.client_finished:
            self._promote_after_close()

    def _note_gap(self, conn, direction, previous_seq, observed_at):
        stream = conn.streams[direction]
        missing = stream.missing_bytes
        gap = conn.tcp_gap_details.get(direction)
        waiting = gap is not None and gap['status'] == 'waiting'
        if not missing:
            if waiting:
                gap['status'] = 'filled'
        elif waiting and previous_seq == stream.next_seq:
            gap['missing_bytes'] = missing
        else:
            number, phase = conn.last_phase or (None, None)
            conn.tcp_gap_details[direction] = {
                'direction': direction, 'status': 'waiting', 'missing_bytes': missing,
                'time': observed_at, 'round': number, 'phase': phase,
            }

    def resume_acknowledged_gaps(self, now: float) -> None:
        for key, conn in self.connections.items():
            if self._superseded(conn):
                continue
            for direction in conn.streams:
                gap = conn.tcp_gap_details.get(direction)
                if not gap or gap['status'] != 'waiting' or now - gap['time'] < _GAP_GRACE:
                    continue
                stream = conn.streams[direction]
                previous_seq = stream.next_seq
                data = stream.resume_acknowledged()
                if not data and direction == 'down' and stream.pending:
                    start, pending = stream.contiguous_after_gap()
                    anchor = find_downstream_phase(pending, conn.model.current_round)
                    if anchor is None and conn.model.current_round > 1:
                        anchor = find_downstream_phase(pending, 1)
                    if anchor is not None:
                        offset, _number, _phase = anchor
                        data = stream.resume_at(start + offset)
                if not data:
                    continue
                gap['status'] = 'resumed'
                self.tcp_gap_resumes += 1
                # 缺口两侧的半帧不能拼接，也不再沿用可能已过期的阶段。
                conn.decoder.reset(direction)
                if not self._superseded(conn):
                    conn.model.ledger.interrupt()
                    conn.model.interrupt_boss_timeline()
                if direction == 'down':
                    self._invalidate_phase(conn)
                conn.pending_plan = None
                conn.shop_pending = None
                conn.shop_states.clear()
                self._note_gap(conn, direction, previous_seq, now)
                self._consume(conn, key, direction, data, recovered=True, timestamp=now)

    @staticmethod
    def _invalidate_phase(conn: Connection, *, broken: bool = False) -> None:
        conn.last_phase = None
        conn.provisional_phase = None
        conn.last_state = None
        conn.boss_round = None
        conn.model.current_round = 0
        if broken:
            conn.phase_broken = True

    def _consume(self, conn, key, direction, data, *, recovered=False, timestamp=None):
        if not data:
            return
        rejected = conn.decoder.scene_candidate_rejections
        messages = conn.decoder.feed(direction, data)
        self.scene_candidate_rejections += conn.decoder.scene_candidate_rejections - rejected
        for msg in messages:
            # 重连后的旧流仍可能承载下一局。仅允许组队和完整身份进入归局判断，
            # 旧场景、尾包和解析失败均不能写入与新连接共享的战报。
            superseded = self._superseded(conn)
            if superseded and (direction != 'down' or msg.message_id not in (300, 802)):
                continue
            self.wire_ordinal += 1
            if self.checkpoint and msg.message_id == 300:
                self.checkpoint.clear()
            try:
                event = decode_message(msg)
            except WireError as exc:
                if superseded:
                    continue
                if (direction == 'down' and msg.message_id == 300 and exc.roster
                        and (exc.roster.get('banned_bonds') or exc.roster.get('banned_units'))
                        and exc.scene_round in (None, 0, 1)):
                    scene_round = exc.scene_round or 0
                    partial_event = {
                        'kind': 'phase',
                        'round': scene_round,
                        'state': exc.scene_state,
                        'phase': 'loading' if scene_round == 0 else 'other',
                        'runtime': {},
                        'player_status': {},
                        'last_hp_cost': {},
                        'boss_record_rounds': (),
                        'defeated_boss_rounds': (),
                        'boss_hp': None,
                        'spawn_preview': (),
                        'preparations': (),
                        'global_effects': (),
                        'shops': [],
                        'boss_plan': None,
                        'spawn_groups': (),
                        'boss_spawns': (),
                        'escaped_details': None,
                        'escaped_enemies': None,
                        'escaped_players': None,
                        **exc.roster,
                    }
                    self._record_event(conn, key, msg.message_id, partial_event, recovered=recovered, timestamp=timestamp)
                    continue
                if direction == 'down' and msg.message_id == 300 and exc.roster:
                    # 即使重连 300 帧在场景尾部触发 WireError，也先抢救已完整解出的 roster（昵称/自选外援编队表/模式/禁选）
                    roster = exc.roster
                    if roster.get('players'):
                        conn.model.set_players(roster['players'])
                    if roster.get('stage_id') and not conn.model.stage_id:
                        conn.model.stage_id = str(roster['stage_id'])
                    if roster.get('mode_id') and not conn.model.battle_config.get('mode_id'):
                        conn.model.battle_config = {
                            k: roster[k] for k in ('mode_id', 'boss_id', 'hidden_boss_id') if k in roster
                        }
                    if roster.get('banned_bonds') and not conn.model.banned_bonds:
                        conn.model.banned_bonds = tuple(dict.fromkeys(roster['banned_bonds']))
                    if roster.get('squads') or roster.get('banned_units'):
                        conn.model.set_roster_squads(roster.get('squads'), roster.get('banned_units'))
                self.parse_errors += 1
                error_key = f'{direction} {msg.message_id}'
                previous = self.parse_error_details.pop(error_key, None)
                self.parse_error_details[error_key] = {'count': previous['count'] + 1 if previous else 1, 'direction': direction, 'message_id': msg.message_id, 'body_length': len(msg.body), 'offset': exc.offset, 'reason': str(exc)}
                if msg.message_id in [300, 302]:
                    self._invalidate_phase(conn, broken=True)
                if msg.message_id in [300, 302, 306, 354]:
                    conn.shop_pending = None
                    conn.shop_states.clear()
                    conn.model.ledger.interrupt()
                continue
            if event is None:
                if msg.message_id > 2:
                    self.unknown[f'{direction} {msg.message_id}'] += 1
                continue
            self._record_event(conn, key, msg.message_id, event, recovered=recovered, timestamp=timestamp)

    @staticmethod
    def _loading(event: dict) -> bool:
        return event['kind'] == 'phase' and event['round'] == 0 and event['phase'] == 'loading'

    @staticmethod
    def _reset_match(conn: Connection) -> None:
        conn.model = MatchStats()
        conn.match_key = conn.serial = conn.player = conn.boss_round = None
        conn.last_phase = conn.provisional_phase = conn.last_state = conn.pending_plan = conn.shop_pending = None
        conn.ambiguous_plan = None
        conn.phase_broken = False
        conn.trace_scene_ended = False
        conn.local_finishes.clear()
        conn.shop_states.clear()

    @staticmethod
    def _apply_team_bans(conn: Connection, event: dict) -> None:
        conn.model.banned_bonds = tuple(event['banned_bonds'])
        conn.model.banned_units[0] = event['banned_units']
        if event['mode_id']:
            conn.model.battle_config['mode_id'] = event['mode_id']

    def _adopt_draft(self, conn: Connection, draft: Connection, scene: dict) -> None:
        conn.serial = draft.serial
        if 0 in draft.model.banned_units and accepts_team_bans(draft.model.battle_config.get('mode_id', ''), scene):
            conn.model.banned_bonds = draft.model.banned_bonds
            conn.model.banned_units[0] = draft.model.banned_units[0]
        if draft.model.spawn_plan or draft.pending_plan:
            # 只合入预告，保留新连接的数量、类型及两端最早的可见轮次和来源。
            plans = MatchStats()
            plans.spawn_plan = draft.model.spawn_plan
            if draft.pending_plan:
                previews, source = draft.pending_plan
                plans.add_spawn_plan((p for p in previews if (p.round_number, p.action_index, p.enemy_id)
                                      not in plans.spawn_plan), source)
            conn.model.merge_reconnect(plans)
            self.plan_303_transferred += 1
        # 组队连接可被下一局复用，已交接的草稿不能再次提供旧局数据。
        self._reset_match(draft)

    def _record_event(self, conn: Connection, key: tuple, message_id: int, event: dict, *, recovered=False, timestamp=None) -> None:
        if self.checkpoint and self.checkpoint.resume(key, conn, message_id, event):
            if conn.serial is None:
                self.match_serial += 1
                conn.serial = self.match_serial
            if conn.match_key is not None:
                self.matches[conn.match_key] = (conn.model, conn.serial, conn.generation)
            self.current = (key, conn)
        self.message_count += 1
        if message_id in (300, 302, 303, 311, 313):
            self.report_events[message_id] += 1
        if event['kind'] == 'phase' and (event['phase'] == 'boss' or conn.model.is_boss_round(event['round'])):
            if event['phase'] == 'boss':
                self.boss_events['phase'] += 1
            elif event['phase'] in ('settle', 'end'):
                self.boss_events['terminal'] += 1
        first_full = message_id == 300 and conn.match_key is None
        team_update = event['kind'] == 'team_status' and bool(event['banned_bonds'] or event['banned_units'])
        loading = self._loading(event)
        active = self.current[1] if self.current else None
        if message_id in (802, 809) and not conn.model.rounds:
            ledger = conn.model.ledger
            if message_id == 809:
                ledger.candidate = event['band_id']
            elif not ledger.candidate:
                bands = event.get('team_bands', []) + event.get('tail_bands', [])
                choices = {band for band in bands if band}
                if len(choices) == 1 and len(event.get('team_bands', [])) == 1:
                    ledger.candidate = choices.pop()
        if team_update:
            if active and active.in_progress():
                # 队友离队也会广播 802；只有下一局的正式身份能认领这份禁选。
                self.pending_team = PendingTeam(active.match_key, active.serial,
                                                max(active.model.rounds, default=0), event)
                return
            self.pending_team = None
            if conn.match_key is not None or conn.model.rounds or (
                    active and active is not conn and conn.serial is not None and active.match_key is not None):
                self._reset_match(conn)
        pending = self.pending_team
        if pending and (active is None or not active.in_progress()
                        or (pending.match_key, pending.serial) != (active.match_key, active.serial)):
            self.pending_team = pending = None
        opening_finish = event['kind'] == 'self_finish' and event['round'] == 1 and not event['from_rejoin']
        opening_scene = (event['kind'] == 'phase' and event['round'] == 1 and 'stage_seed' not in event
                         and event['phase'] in ('prep', 'special_prep', 'self'))
        opening = (not recovered and (opening_finish or opening_scene) and active is not None
                   and any(number > 1 for number in active.model.rounds))
        if opening and active is conn and not conn.closed:
            staged_opening = bool(conn.pending_plan and any(preview.round_number == 1 for preview in conn.pending_plan[0]))
            ended = conn.last_phase is not None and conn.last_phase[1] == 'end'
            if opening_scene or staged_opening or ended:
                staged_plans = [(*conn.pending_plan, 0)] if conn.pending_plan else []
                # Earlier stages deliberately held forecasts until a round boundary.
                # Retain this local evidence across a reset but reattribute only R1 rows.
                ambiguous = conn.ambiguous_plan
                self._reset_match(conn)
                conn.ambiguous_plan = ambiguous
                for previews, source, seen_round in staged_plans:
                    conn.model.add_spawn_plan((preview for preview in previews if preview.round_number == 1),
                                              source, seen_round)
        previous_key = conn.match_key
        if event['kind'] == 'phase' and not self._identify_match(conn, event):
            return
        new_identity = message_id == 300 and conn.match_key is not None and conn.match_key not in self.matches
        if (new_identity and active is not None and active is not conn and not active.model.rounds
                and active.match_key is None and active.last_phase is None and active.serial is not None
                and conn.serial is None
                and (not active.model.banned_bonds or not event.get('banned_bonds')
                     or set(active.model.banned_bonds) == set(event['banned_bonds']))):
            self._adopt_draft(conn, active, event)
        if pending and message_id == 300 and conn.match_key is not None:
            if (new_identity and conn.match_key != pending.match_key
                    and accepts_team_bans(pending.event['mode_id'], event)):
                self._apply_team_bans(conn, pending.event)
            self.pending_team = None
        previous_round = conn.model.current_round
        self._apply(conn, event, timestamp)
        ledger = conn.model.ledger
        if message_id not in (802, 809) and not conn.phase_broken:
            ledger.accept(message_id, event, conn.player, conn.generation, conn.model.squads.get(conn.player, ()))
        if self.checkpoint and message_id in (300, 302, 303, 306, 310, 311, 313, 320, 328, 332, 341, 344, 348, 354):
            self.checkpoint.dirty = True
        if conn.explicitly_ended():
            if self.checkpoint and key == self.checkpoint.key:
                self.checkpoint.clear()
            if not ledger.closed:
                ledger.close()
            conn.ambiguous_plan = None
            if conn.match_key is not None:
                self.ended_matches.add(conn.match_key)
        elif conn.ambiguous_plan and conn.match_key is not None:
            previews, source, round_hint = conn.ambiguous_plan
            if (event['kind'] in ('phase', 'self_finish', 'help_finish')
                    or conn.model.current_round > previous_round):
                # 同流的下一帧场景才确认归属；新局从加载期可见，同局迟到预告只补空轮、不污染已有波次。
                same_match = previous_key == conn.match_key
                if same_match:
                    confirmed_rounds = {number for number, _, _ in conn.model.spawn_plan}
                    previews = tuple(preview for preview in previews if preview.round_number not in confirmed_rounds)
                if previews:
                    plans = MatchStats()
                    plans.add_spawn_plan(previews, source, round_hint if same_match else 0)
                    conn.model.merge_reconnect(plans)
                conn.ambiguous_plan = None
        if conn.serial is None and (conn.model.rounds or conn.model.spawn_plan or conn.model.battle_config or conn.model.banned_bonds or conn.model.banned_units):
            self.match_serial += 1
            conn.serial = self.match_serial
        if self.pending_team and conn is active:
            if opening_scene and opening and conn.in_progress() and conn.match_key is None:
                # 无种子 R1 只确定新局序号，候选禁选仍要等正式 300 确认模式。
                self.pending_team = PendingTeam(None, conn.serial, 1, pending.event)
            elif (not conn.in_progress() or conn.serial != pending.serial
                  or max(conn.model.rounds, default=0) > pending.round_number):
                self.pending_team = None
        if event['kind'] == 'phase' and conn.match_key is not None:
            self.matches[conn.match_key] = (conn.model, conn.serial, conn.generation)
        if self.shop_recorder:
            self.shop_recorder.accept(conn, event, self.wire_ordinal)
        confirmed_scene = event['kind'] == 'phase' and (loading or event['round'] or event.get('mode_id'))
        has_report = conn.serial is not None
        # 建连顺序不是对局顺序。首次取得身份的完整场景优先于仅有零散数据的临时战报。
        replaces_partial = (first_full and conn.match_key is not None and active is not None
                            and not active.closed and active.serial is not None
                            and active.match_key is None and active.last_phase is None)
        # With no usable downlink, an opening settlement on a newer connection can
        # identify the next match even while the previous TCP socket still exists.
        replaces_on_opening = opening and (opening_scene or (active.last_phase is None and conn.match_key is None))
        if not new_identity and active and active.excludes_known_match(conn.match_key, self.ended_matches):
            return
        if not conn.closed and (has_report or loading) and (
                active is None or new_identity or replaces_partial or team_update or (conn.generation > active.generation and (
                    active.closed or active.client_finished or replaces_on_opening or (has_report and active.serial is None)
                    or (active.last_phase is not None and active.last_phase[1] == 'end')
                    or (conn.match_key is not None and conn.match_key == active.match_key)
                    or (not recovered and confirmed_scene
                        and (conn.match_key is not None or active.match_key is None))))):
            self.current = (key, conn)

    def retire_connections(self, keys) -> None:
        """Use the game-owned TCP table even if the capture missed the teardown packets."""
        for key in keys:
            if self.checkpoint and key == self.checkpoint.key:
                self.checkpoint.clear()
            conn = self.connections.pop(key, None)
            if conn is not None:
                conn.closed = True
        self._promote_after_close()

    def _promote_after_close(self) -> None:
        if not self.current or not (self.current[1].closed or self.current[1].client_finished):
            return
        active = self.current[1]
        self.pending_team = None
        # The replacement connection may already have emitted its first result before the table refreshed.
        self.current = max(((key, conn) for key, conn in self.connections.items()
                            if conn.generation > active.generation and not (conn.closed or conn.client_finished) and conn.serial is not None
                            and not active.excludes_known_match(conn.match_key, self.ended_matches)
                            and not self._superseded(conn)),
                           key=lambda item: item[1].generation, default=self.current)

    def _identify_match(self, conn: Connection, event: dict) -> bool:
        uid = event.get('self_uid')
        if 'stage_seed' not in event or not event.get('players'):
            if self._superseded(conn):
                return False
            if self._loading(event) and conn.model.rounds:
                # Explicit loading without a roster: start a provisional match, not a round rollback.
                # A subsequent full scene can still recover a known match via self.matches.
                self._reset_match(conn)
            if conn.player is None and uid in range(1, 5):
                conn.player = uid
            return True
        game = (event.get('stage_id'), event['stage_seed'], tuple(sorted(event['players'].items())))
        same_game = conn.match_key is not None and conn.match_key[:3] == game
        opening_draft = conn.match_key is None and max(conn.model.rounds, default=0) <= 1 and (
            0 in conn.model.banned_units or conn.ambiguous_plan is not None)
        reset_partial = (conn.match_key is None and not opening_draft and bool(conn.model.rounds)
                         and (event['round'] < conn.model.current_round
                              or (event['phase'] == 'loading' and event['round'] == 0)
                              or (uid in range(1, 5) and conn.player and uid != conn.player
                                  and conn.player not in conn.model.eliminated)))
        if uid not in range(1, 5):
            uid = conn.player if same_game or (conn.match_key is None and not reset_partial) else None
        elif (same_game and conn.player in range(1, 5)) or (
            not reset_partial
            and conn.match_key is None
            and conn.player in range(1, 5)
            and conn.player in conn.model.eliminated
        ):
            uid = conn.player
        fingerprint = (*game, uid)
        if fingerprint not in self.matches:
            # 同一地图种子和队伍只有一个候选时，缺失席位不应制造第二局；
            # 本机在同局重连前已阵亡观战时，也不能因 self_uid 切到存活队友而分裂出第二局。
            compatible = [
                key for key in self.matches
                if key[:3] == game and (
                    uid is None
                    or key[3] is None
                    or key[3] in self.matches[key][0].eliminated
                )
            ]
            if len(compatible) == 1:
                fingerprint = compatible[0]
                if fingerprint[3] in range(1, 5):
                    uid = fingerprint[3]
        previous = self.matches.get(fingerprint)
        if previous:
            active = self.current[1] if self.current else None
            if previous[2] > conn.generation or (active and active.excludes_known_match(fingerprint, self.ended_matches)):
                return False
        conn.player = uid if uid is not None else fingerprint[3]
        if fingerprint == conn.match_key:
            return True
        conn.shop_pending = None
        conn.shop_states.clear()
        if previous is None and conn.match_key is None and not reset_partial:
            # A full scene can reveal that provisional packets on this socket belonged
            # to an older run. Keep only evidence compatible with the confirmed round.
            number = event['round']
            provisional = conn.model
            if 0 in provisional.banned_units and not accepts_team_bans(provisional.battle_config.get('mode_id', ''), event):
                provisional.banned_bonds = ()
                del provisional.banned_units[0]
            if not opening_draft and (provisional.rounds or provisional.spawn_plan or provisional.battle_config):
                model = MatchStats()
                model.rounds = {round_number: row for round_number, row in provisional.rounds.items()
                                if round_number <= number}
                model.eliminated = {seat: r for seat, r in provisional.eliminated.items() if r <= number}
                for seat in model.eliminated:
                    model.hp[seat] = provisional.hp[seat]
                    model.runtime_alive[seat] = False
                model.spawn_plan = {key: row for key, row in provisional.spawn_plan.items()
                                    if key[0] >= number}
                model.self_battle_peaks = {
                    rno: dict(entries)
                    for rno, entries in provisional.self_battle_peaks.items()
                    if rno <= number
                }
                model.seat_piece_history = {
                    s: dict(entries) for s, entries in provisional.seat_piece_history.items()
                }
                model.merge_prep_trace(provisional, max_round=number, self_seat=conn.player)
                model.ledger = provisional.ledger
                conn.model = model
                if not provisional.rounds:
                    conn.serial = None
                conn.local_finishes = {round_number: finish for round_number, finish in conn.local_finishes.items()
                                       if round_number <= number}
        if previous and previous[2] != conn.generation:
            previous[0].interrupt_boss_timeline()
        if previous and conn.match_key is None and not reset_partial:
            # 全量场景确认同一局后，补回新连接先收到的独立回合与预告。
            previous[0].merge_reconnect(conn.model, self_seat=conn.player)
        if previous or conn.match_key is not None or reset_partial:
            conn.model, conn.serial = previous[:2] if previous else (MatchStats(), None)
            conn.boss_round = None
        if conn.match_key is not None or reset_partial:
            conn.local_finishes.clear()
            conn.pending_plan = None
        conn.match_key = fingerprint
        conn.last_phase = None
        conn.provisional_phase = None
        conn.phase_broken = False
        conn.last_state = None
        return True

    @staticmethod
    def _boss_context(conn: Connection, *, allow_terminal: bool = False) -> int | None:
        if conn.last_phase is None:
            return None
        number, phase = conn.last_phase
        if not conn.model.is_boss_round(number) or number != conn.model.current_round:
            return None
        if phase == 'boss' and conn.boss_round == number:
            return number
        row = conn.model.rounds.get(number)
        if allow_terminal and phase in ('settle', 'end') and row is not None and row.boss_ended:
            return number
        return None

    @staticmethod
    def _infer_boss_round_without_phase(conn: Connection) -> int | None:
        expected = conn.model.expected_boss_rounds()
        first_boss = expected[0] if expected else 14
        second_boss = expected[1] if len(expected) >= 2 else None
        rounds = conn.model.rounds
        latest_round = max(rounds, default=0)

        if second_boss is not None:
            second_row = rounds.get(second_boss)
            if (
                second_row is not None
                and not second_row.boss_ended
                and second_boss not in conn.model.defeated_boss_rounds
                and (
                    second_row.phase == 'boss'
                    or (latest_round == second_boss and second_row.phase not in ('settle', 'end'))
                )
            ):
                return second_boss

        first_row = rounds.get(first_boss)
        if (
            not (first_row is not None and (first_row.boss_ended or first_row.phase in ('settle', 'end')))
            and first_boss not in conn.model.defeated_boss_rounds
            and latest_round in (first_boss - 1, first_boss)
            and not any(
                r > first_boss and row.phase in ('prep', 'special_prep', 'self', 'assist', 'boss', 'settle', 'end')
                for r, row in rounds.items()
            )
        ):
            return first_boss

        return None

    @classmethod
    def _boss_data_context(cls, conn: Connection, *, allow_gap_infer: bool = False) -> tuple[int | None, bool]:
        confirmed = cls._boss_context(conn, allow_terminal=True)
        if confirmed is not None:
            return confirmed, False
        if conn.last_phase is None:
            if not allow_gap_infer or conn.phase_broken:
                return None, False
            inferred_round = cls._infer_boss_round_without_phase(conn)
            if inferred_round is not None:
                return inferred_round, True
            return None, False
        number, _phase = conn.last_phase
        expected = conn.model.expected_boss_rounds()
        first_boss = expected[0] if expected else 14
        if number == first_boss - 1:
            return first_boss, True
        if number == first_boss:
            return number, True
        return None, False

    @classmethod
    def _boss_uplink_context(cls, conn: Connection, steps) -> tuple[int | None, bool]:
        confirmed = cls._boss_context(conn)
        if confirmed is not None:
            return confirmed, False
        if conn.last_phase is not None:
            return None, False
        has_hit = any(
            op == 3 and len(params) == 4 and 0 < params[0] < MAX_UPLINK_HIT_DAMAGE and 1 <= params[3] <= 4
            for _, actions in steps
            for op, params in actions
        )
        if not has_hit:
            return None, False
        inferred_round = cls._infer_boss_round_without_phase(conn)
        if inferred_round is not None:
            row = conn.model.rounds.get(inferred_round)
            prev = conn.model.rounds.get(inferred_round - 1)
            if row and row.phase in ('prep', 'special_prep') and prev and prev.boss_ended and not row.boss_official:
                return None, False
            conn.model.observe_round(inferred_round)
            return inferred_round, True
        return None, False

    @staticmethod
    def _trace_shop(conn, event, number, timestamp):
        if not conn.trace_scene_ended and conn.player not in conn.model.eliminated and any(
                shop.get('seat') == conn.player for shop in event.get('shops') or ()):
            conn.model.record_prep_trace(conn.player, timestamp, number)

    def _apply(self, conn, event, timestamp=None):
        kind = event['kind']
        if kind == 'team_status':
            if event['banned_bonds'] or event['banned_units']:
                self._apply_team_bans(conn, event)
            return
        if kind == 'bond_stack':
            conn.model.add_bond_updates(event['source_inst_id'], event['updates'], conn.player, event.get('req_seq'))
            return
        if kind == 'spawn_plan':
            source = f"上行 {event['message_id']}"
            previous_rounds = [number for number in conn.model.rounds if number > 1]
            rollover = bool(previous_rounds) and any(preview.round_number == 1 for preview in event['previews'])
            round_hint = conn.last_phase[0] if conn.last_phase is not None else 0
            if not rollover and round_hint:
                round_one_has_leaks = bool(conn.model.rounds.get(1) and conn.model.rounds[1].leaks is not None)
                rollover = (round_hint > 1 and any(preview.round_number == 1 for preview in event['previews'])
                            and round_one_has_leaks)
            if rollover and conn.match_key is not None and conn.in_progress():
                self.plan_303_rollover_blocked += 1
                conn.ambiguous_plan = (event['previews'], source, round_hint)
                return
            if rollover:
                self._reset_match(conn)
                conn.current_candidate_round = 0
                previous_rounds = []
                round_hint = 0
            if conn.match_key is None and not previous_rounds:
                # A round-one forecast received during initial loading belongs to the current run.
                conn.model.add_spawn_plan(event['previews'], source, round_hint)
            else:
                # Preserve forecasts across missing or delayed scene packets. A next
                # forecast replaces the pending snapshot so reconnects cannot strand it.
                if conn.pending_plan:
                    conn.model.add_spawn_plan(*conn.pending_plan)
                conn.pending_plan = (event['previews'], source)
                if conn.match_key is None:
                    conn.model.add_spawn_plan(event['previews'], source, round_hint)
                else:
                    # The preview includes its target round; keep it even if the
                    # corresponding downlink scene never arrives after reconnect.
                    conn.model.add_spawn_plan(event['previews'], source, round_hint)
            return
        else:
            if kind in ('preparation', 'shop_purchase_result'):
                if event.get('shops'):
                    late_preparation = (kind == 'preparation' and conn.last_phase is not None
                                        and conn.last_phase[0] == event['preparation'][2]
                                        and conn.last_phase[1] in ('self', 'assist', 'boss', 'settle', 'end'))
                    conn.model.set_shops(event['shops'], late_preparation=late_preparation)
                if kind == 'shop_purchase_result':
                    preparation = event.get('preparation')
                    if preparation:
                        seat, _hp, number = preparation[:3]
                        if ((conn.last_phase is None or conn.last_phase[0] < number) and 1 <= seat <= 4
                                and seat not in conn.model.eliminated
                                and max(1, conn.model.current_round) <= number <= 15):
                            conn.model.observe_round(number)
                            conn.model.current_round = number
                            conn.provisional_phase = (number, 'prep')
                        if conn.player is None and seat in range(1, 5) and seat not in conn.model.eliminated:
                            conn.player = seat
                        phase = conn.last_phase if conn.last_phase and conn.last_phase[0] == number else conn.provisional_phase
                        if phase in ((number, 'prep'), (number, 'special_prep')):
                            self._trace_shop(conn, event, number, timestamp)
                    self._flush_local_finishes(conn)
                    return None
                preparation = event['preparation']
                seat, hp, number = preparation[:3]
                if 1 <= seat <= 4 and max(1, conn.model.current_round) <= number <= 15:
                    if conn.last_phase and conn.last_phase[0] == number and conn.last_phase[1] not in ('prep', 'special_prep'):
                        return
                    if seat in conn.model.eliminated:
                        return  # 准备快照没有复活标记；以服务端 runtime 的确认结果为准。
                    # Server preparation includes a round, but need not distinguish normal/special phases.
                    if conn.last_phase is None or conn.last_phase[0] < number:
                        conn.provisional_phase = (number, 'prep')
                    conn.model.observe_round(number)
                    conn.model.current_round = number
                    conn.model.set_players({seat: ''})
                    conn.model.set_prep_extras(number, preparation)
                    self._trace_shop(conn, event, number, timestamp)
                    if hp > 0:
                        conn.model.set_player_status(number, {seat: {'hp': hp}})
                return None
            else:
                if kind == 'phase':
                    number = event['round']
                    phase = event['phase']
                    conn.trace_scene_ended = phase == 'end'
                    conn.model.prep_phase(number, phase, timestamp, has_runtime=bool(event.get('player_status')))
                    conn.model.prep_force_end_ts = event.get('force_end_ts')
                    if event.get('players'):
                        conn.model.set_players(event['players'])
                    if event.get('stage_id'):
                        conn.model.stage_id = str(event['stage_id'])
                    if event.get('mode_id'):
                        conn.model.battle_config = {key: event[key] for key in ['mode_id', 'boss_id', 'hidden_boss_id']}
                    if event.get('banned_bonds') and not conn.model.banned_bonds:
                        conn.model.banned_bonds = tuple(dict.fromkeys(event['banned_bonds']))
                    if event.get('squads') or event.get('banned_units'):
                        conn.model.set_roster_squads(event.get('squads'), event.get('banned_units'))
                    if event.get('shops'):
                        conn.model.set_shops(event['shops'])
                    for plan in event.get('boss_plans', ()):
                        if any(group.get('seats') for group in plan.get('group_sizes', ())) or plan['hidden'] not in conn.model.known_boss_plans:
                            conn.model.known_boss_plans[plan['hidden']] = plan
                    for seat, raw in event.get('earlier_deployments', ()):
                        conn.model.raw_stack_peaks(seat, number, raw)
                    if event.get('scene_bonds'):
                        conn.model.set_scene_bonds(number, event['scene_bonds'])
                    if event.get('boss_records_raw'):
                        for is_hidden, defeated in event['boss_records_raw']:
                            if defeated:
                                conn.model.defeated_boss_rounds.add(conn.model.resolve_boss_record_round(is_hidden))
                    elif event.get('defeated_boss_rounds'):
                        conn.model.defeated_boss_rounds.update(
                            round_no for round_no in event['defeated_boss_rounds'] if conn.model.is_boss_round(round_no)
                        )
                    if event.get('enemy_types'):
                        conn.model.enemy_types = event['enemy_types']
                    if conn.pending_plan:
                        previews, source = conn.pending_plan
                        if event['phase'] != 'end':
                            conn.model.add_spawn_plan((preview for preview in previews if preview.round_number == number),
                                                      source, number)
                        conn.pending_plan = None
                    previews = event['spawn_preview']
                    conn.model.add_spawn_plan(previews, '下行', number)
                    if not number and event['phase'] in ('loading', 'end'):
                        if event['phase'] == 'end' and conn.boss_round is not None:
                            conn.model.finish_boss_round(conn.boss_round)
                        self._invalidate_phase(conn, broken=(event['phase'] == 'end'))
                    if number:
                        terminal = phase in ('settle', 'end')
                        # An end scene may be the first Boss event we see. Its runtime
                        # belongs here only if the Boss is tied to this same round.
                        previous_boss = conn.boss_round
                        continued_terminal = (conn.last_phase in ((number, 'settle'), (number, 'end'))
                                              and self._boss_context(conn, allow_terminal=True) == number)
                        hp_costs = event.get('last_hp_cost')
                        if hp_costs:
                            cost_round = number - 1 if phase in ('prep', 'special_prep') else number
                            conn.model.set_hp_costs(cost_round, hp_costs)
                            if conn.last_phase == (number - 1, 'self') and phase in ('prep', 'special_prep'):
                                conn.model.set_help_skipped(number - 1, hp_costs)
                            else:
                                if conn.last_phase == (number, 'self') and phase == 'settle':
                                        conn.model.set_help_skipped(number, hp_costs)
                        conn.last_phase = (number, phase)
                        conn.provisional_phase = None
                        conn.phase_broken = False
                        raw_state = event.get('state')
                        conn.last_state = int(raw_state) if isinstance(raw_state, int) and not isinstance(raw_state, bool) else None
                        conn.model.set_phase(number, phase)
                        if phase in ('prep', 'special_prep'):
                            self._trace_shop(conn, event, number, timestamp)
                    if number:
                        if phase in ('prep', 'special_prep', 'self'):
                            conn.current_candidate_round = number
                        if any((1 <= preview.round_number <= 15 for preview in previews)):
                            previews = tuple((preview for preview in previews if preview.round_number == number))
                        conn.model.set_spawns(number, previews, event['spawn_groups'], event['boss_spawns'])
                        if phase in ['prep', 'special_prep', 'self', 'boss']:
                            conn.model.set_global_effects(number, event['global_effects'])
                        if phase in ['prep', 'special_prep']:
                            for preparation in event['preparations']:
                                conn.model.set_prep_extras(number, preparation, event['player_status'])
                        if (phase == 'boss' or conn.model.is_boss_round(number)) and event.get('boss_plan'):
                            hidden = number == conn.model.resolve_boss_record_round(True)
                            plan = event['boss_plan']
                            if plan.get('hidden') == hidden and any(group.get('seats') for group in plan.get('group_sizes', ())):
                                conn.model.known_boss_plans[hidden] = plan
                            if hidden in conn.model.known_boss_plans:
                                conn.model.set_boss_plan(number, conn.model.known_boss_plans[hidden])
                        if event.get('escaped_players') is not None:
                            conn.model.set_leaks(number, event['escaped_players'], escaped_enemies=event['escaped_enemies'], escaped_details=event['escaped_details'])
                        if previous_boss is not None and (number != previous_boss or terminal):
                            if not terminal and number != previous_boss and any(damage > 0 for damage in (event.get('runtime') or {}).values()):
                                conn.model.set_boss_totals(previous_boss, event['runtime'], at_settlement=True)
                                self.boss_events['terminal'] += 1
                            conn.model.finish_boss_round(previous_boss)
                            conn.boss_round = None
                        if phase == 'boss':
                            conn.boss_round = number
                            conn.model.set_boss_hp(number, event.get('boss_hp'))
                        if terminal and (conn.model.is_boss_round(number) or number == previous_boss or continued_terminal or (event.get('boss_hp') or 0) > 0):
                            record_rounds = (
                                tuple(conn.model.resolve_boss_record_round(is_hidden) for is_hidden, _ in event['boss_records_raw'])
                                if event.get('boss_records_raw')
                                else event.get('boss_record_rounds', ())
                            )
                            boss_linked = (number == previous_boss or continued_terminal
                                           or number in record_rounds
                                           or (event.get('boss_hp') or 0) > 0)
                            if boss_linked:
                                conn.model.set_boss_hp(number, event.get('boss_hp'))
                                conn.model.set_boss_totals(number, event['runtime'], at_settlement=True)
                                conn.model.finish_boss_round(number)
                model = conn.model
                if kind in ('phase', 'runtime') and event.get('player_status'):
                        model.set_player_status(model.current_round, event['player_status'], phase=event.get('phase', '') if kind == 'phase' else '', timestamp=timestamp)
                if kind in ('phase', 'runtime') and event.get('runtime'):
                        model.set_players(dict.fromkeys(event['runtime'], ''))
                        has_damage = any(damage > 0 for damage in event['runtime'].values())
                        if kind == 'runtime' and has_damage:
                            self.boss_events['runtime'] += 1
                        boss_round, inferred = (self._boss_data_context(conn, allow_gap_infer=has_damage) if kind == 'runtime'
                                                else (self._boss_context(conn), False))
                        if boss_round is None and kind == 'runtime' and has_damage and conn.last_phase is not None:
                            last_round, last_phase_name = conn.last_phase
                            prev_boss_round = last_round - 1
                            prev_row = model.rounds.get(prev_boss_round)
                            if (last_phase_name in ('prep', 'special_prep')
                                    and model.is_boss_round(prev_boss_round)
                                    and prev_row is not None
                                    and prev_row.boss_ended
                                    and not any(prev_row.boss_settlement.values())):
                                model.set_boss_totals(prev_boss_round, event['runtime'], at_settlement=True)
                        if boss_round is not None:
                            if not inferred or has_damage:
                                model.set_boss_totals(boss_round, event['runtime'], inferred=inferred)
                            if inferred and has_damage:
                                self.boss_events['inferred'] += 1
                if kind == 'broadcast_milestone':
                    model.record_broadcast_milestone(event['uid'], event['code'], model.current_round, event['args'])
                if kind == 'boss_ratio':
                    self.boss_events['ratio'] += 1
                    boss_round, inferred = self._boss_data_context(conn, allow_gap_infer=True)
                    if boss_round is not None:
                        model.set_boss_ratio(boss_round, event['uid'], event['ratio'], inferred=inferred)
                        if inferred:
                            self.boss_events['inferred'] += 1
                    else:
                        self.boss_events['unassigned'] += 1
                if kind == 'step':
                    uplink = event.get('uplink', False)
                    active_round = max(model.current_round, max(model.rounds, default=0))
                    if uplink and conn.player is None and event.get('uid') in range(1, 5):
                        if not model.eliminated or active_round <= min(model.eliminated.values()):
                            conn.player = event['uid']
                    rank = not uplink and any(op == 20 and params and len(params) % 3 == 0
                                              for _, actions in event['steps'] for op, params in actions)
                    has_boss_step_op = rank or any(op in (8, 9) and len(params) >= 2
                                                   for _, actions in event['steps'] for op, params in actions)
                    boss_round, inferred = (self._boss_uplink_context(conn, event['steps'])
                                            if uplink else self._boss_data_context(conn, allow_gap_infer=has_boss_step_op))
                    # Official Boss results can be tied to the nearest confirmed Boss round.
                    if rank:
                        self.boss_events['rank'] += 1
                        if boss_round is None:
                            self.boss_events['unassigned'] += 1
                        elif inferred:
                            self.boss_events['inferred'] += 1
                    if boss_round is None:
                        for seq, actions in event['steps']:
                            model.record_stack_steps(model.current_round, actions, seq)
                    if boss_round is not None:
                        if uplink and inferred:
                            self.boss_events['inferred'] += 1
                        if has_boss_step_op and inferred:
                            model.observe_round(boss_round)
                        for seq, actions in event['steps']:
                            model.add_step(boss_round, seq, actions, uplink=uplink, uid=event.get('uid'), inferred=inferred)
                number = model.current_round
                data = model.rounds.get(number)
                local_active = conn.player not in model.eliminated or number <= model.eliminated[conn.player]
                if kind == 'board_position':
                    model.update_board_status(number, event['seat'], event['positions'], event['pos_meta'], event['raw_bonds'])
                    phase = conn.provisional_phase or conn.last_phase
                    if (event['seat'] == conn.player and conn.player not in model.eliminated and not conn.trace_scene_ended
                            and phase in ((number, 'prep'), (number, 'special_prep'))):
                        model.record_prep_trace(conn.player, timestamp, number)
                if data and conn.last_phase == (number, 'self') and local_active and not data.self_finish_seen:
                    if kind == 'self_kill':
                        data.self_kills[event['enemy_inst_id']] = event['attacker_inst_id']
                    elif kind == 'self_escape':
                        data.realtime_self_escapes.add((event['enemy_inst_id'], event['is_token']))
                        if conn.player:
                            model.set_self_leaks(number, conn.player, len(data.realtime_self_escapes))
                if kind == 'help_escape' and data and conn.last_phase == (number, 'assist') and data.help_finish is None:
                    data.realtime_help_escapes.add((event['enemy_inst_id'], event['is_token']))
                if kind == 'self_battle_info' and 1 <= event['round'] <= 15:
                    info_round = event['round']
                    info_active = conn.player not in model.eliminated or info_round <= model.eliminated[conn.player]
                    if info_active:
                        if info_round == number and data:
                            data.char_status.update((inst, (hp, sp, respawn)) for inst, hp, sp, respawn in event['char_status'])
                            data.char_info.update((inst, (atk, speed)) for inst, atk, speed in event['char_info'])
                        model.record_self_battle_info(info_round, event['char_info'])
                if kind == 'help_kill':
                    model.add_help_kill(
                        event['enemy_inst_id'],
                        event['is_token'],
                        event['credited_uid'],
                        attacker_inst_id=event.get('attacker_inst_id', 0),
                        damage_src=event.get('damage_src', 0),
                    )
                if kind == 'help_finish':
                    model.set_help_finish(
                        event['round'],
                        event['kills'],
                        from_rejoin=event['from_rejoin'],
                        escaped_enemies=event.get('escaped_enemies', ()),
                        kill_attackers=event.get('kill_attackers', ()),
                        kill_details=event.get('kill_details', ()),
                    )
                if kind == 'self_finish' and 1 <= event['round'] <= 15:
                    number = event['round']
                    # Once local player is eliminated in an earlier round, ignore spectator-mode self_finish packets
                    if conn.player in model.eliminated and number > model.eliminated[conn.player]:
                        return None
                    forward_rejoin = (event['from_rejoin'] and bool(model.rounds)
                                      and number > max(model.rounds) and number not in conn.local_finishes)
                    if not event['from_rejoin'] or forward_rejoin:
                        model.observe_round(number)
                        data = model.rounds[number]
                        data.self_finish_seen = True
                        data.self_kills.update((enemy, attacker) for enemy, attacker, _ in event.get('killed_records', ()))
                        data.char_status.update((inst, (hp, sp, respawn)) for inst, hp, sp, respawn in event.get('char_status', ()))
                        conn.local_finishes[number] = event
                if conn.player is None and conn.local_finishes and kind in ('phase', 'self_finish'):
                    # Actual spawn instances may arrive after the local result, even without a help stage.
                    first_elim = min(model.eliminated.values()) if model.eliminated else None
                    candidates = {
                        model.identify_own_player(number, finish['escaped_ids'])
                        for number, finish in conn.local_finishes.items()
                        if first_elim is None or number <= first_elim
                    } - {None}
                    if len(candidates) == 1:
                        conn.player = candidates.pop()
                self._flush_local_finishes(conn)

    @staticmethod
    def _flush_local_finishes(conn: Connection) -> None:
        if conn.player not in range(1, 5) or not conn.local_finishes:
            return
        model = conn.model
        elim_round = model.eliminated.get(conn.player)
        for number, finish in conn.local_finishes.items():
            if elim_round is not None and number > elim_round:
                continue
            model.set_self_leaks(
                number,
                conn.player,
                finish['escaped_count'],
                escaped_ids=finish['escaped_ids'],
                token_ids=finish['escaped_token_ids'],
            )
        conn.local_finishes.clear()

    def snapshot(self, include_prep_trace=True) -> dict:
        key, conn = self.current if self.current else (None, None)
        player = conn.player if conn else None
        if conn and player is None:
            # 不把协防关联推得的席位写进对局身份。出现冲突或明确席位后重新判断。
            first_elim = min(conn.model.eliminated.values()) if conn.model.eliminated else None
            candidates = {
                conn.model.identify_player_from_help(number, finish['escaped_ids'], finish['escaped_token_ids'])
                for number, finish in conn.local_finishes.items()
                if first_elim is None or number <= first_elim
            } - {None}
            if len(candidates) == 1:
                player = candidates.pop()
        summary = {
            "match": conn.serial if conn else None,
            "packets": self.packet_count,
            "messages": self.message_count,
            "parse_errors": self.parse_errors,
            "parse_error_details": list(reversed(self.parse_error_details.values())),
            "tcp_errors": self.reassembly_errors,
            "tcp_gaps": sum(bool(s.pending) for s in conn.streams.values()) if conn else 0,
            "tcp_gap_details": [dict(gap) for gap in conn.tcp_gap_details.values()] if conn else [],
            "tcp_midstream": bool(conn and not all(s.saw_syn for s in conn.streams.values())),
            "server": list(key[1]) if key else None,
            "self": player,
            "round": conn.model.current_round if conn else 0,
            "phase": (
                conn.last_phase[1] if conn and conn.last_phase
                else (conn.provisional_phase[1] if conn and conn.provisional_phase else ("end" if conn and conn.trace_scene_ended else ""))
            ),
            "state": conn.last_state if conn else None,
            "unknown_messages": dict(self.unknown.most_common(40)),
        }
        if conn and player is not None and conn.player is None:
            summary['self_basis'] = 'help'
        match = conn.model.snapshot(self_seat=player, include_prep_trace=include_prep_trace) if conn else {"players": {}, "rounds": {}}
        if conn:
            for number, row in match['rounds'].items():
                finish = conn.local_finishes.get(number)
                if conn.player is not None:
                    value = conn.model.rounds[number].local_leaks.get(conn.player)
                else:
                    if player is not None and player in conn.model.eliminated and number > conn.model.eliminated[player]:
                        finish = None
                    value = finish['escaped_count'] if finish is not None else None
                    if value is not None and player is None:
                        row['unassigned_self_leaks'] = value
                if value is not None:
                    row['self_leaks'] = value
                    row['self_leak_enemies'] = conn.model.own_leak_enemies(number, player, finish)
        return {"capture": summary, **match}
