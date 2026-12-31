# 青逝痕 Tenkinoko 制作
"""Local battle summaries and one short-lived, userData-scoped recovery point."""

import ctypes as ct
import hashlib
from heapq import nlargest
import json
from math import isfinite
import os
from pathlib import Path
import sys
from threading import Event, Thread
from time import monotonic, time

from .analyzer import Analyzer
from .combat_meter import ArenaTelemetryCoordinator
from .pc_inspector import PcBattleInspector
from .stats import MAX_UPLINK_HIT_DAMAGE, MatchStats
from .wave_power import enemy_template
from .windows_capture import DeferredStats, RetiredConnections, segments


class BattleCheckpoint:
    """磁盘记录只作候选；同一条仍存活的连接给出新回合证据后才接管。"""
    TTL = 30 * 60
    BOSS_SEQS = ('boss_max_step_seq', 'boss_zero_damage_seq', 'boss_pre_combat_max_seq',
                 'boss_combat_start_seq', 'boss_kill_seq')
    BOSS_TIMES = ('boss_started_at', 'boss_last_at', 'boss_combat_started_at', 'boss_combat_ended_at')
    SEEN_LIMIT = 256
    BOARD_MAPS = ('pieces', 'equips', 'traps', 'positions', 'piece_equips', 'pos_meta')

    @staticmethod
    def _seat_map(raw):
        if not isinstance(raw, dict) or any(k not in ('1', '2', '3', '4') for k in raw):
            raise ValueError('invalid checkpoint seats')
        return {int(k): v for k, v in raw.items()}

    @staticmethod
    def _instance_map(raw, field):
        if not isinstance(raw, dict):
            raise ValueError('invalid checkpoint instance map')
        for key, value in raw.items():
            if not key.isdecimal() or not 0 < int(key) < 2**31 or str(int(key)) != key:
                raise ValueError('invalid checkpoint instance')
            if field == 'positions':
                valid = type(value) is int and -(2**31) <= value < 2**31
            elif field in ('piece_equips', 'pos_meta'):
                valid = (isinstance(value, list) and (field != 'pos_meta' or len(value) == 2)
                         and all(type(n) is int and 0 <= n < (256 if field == 'pos_meta' else 2**31) for n in value))
            else:
                valid = type(value) is int and 0 <= value <= 65535
            if not valid:
                raise ValueError('invalid checkpoint instance value')
        return {int(k): v for k, v in raw.items()}

    @classmethod
    def _restore_instances(cls, model, data):
        for field, equip in (('piece_history', False), ('equip_owners', True)):
            for seat, raw in cls._seat_map(data[field]).items():
                instances = cls._instance_map(raw, field)
                if not equip:
                    model.seat_piece_history[seat] = instances
                for inst, ident in instances.items():
                    model.instance_owners[inst] = (seat, ident, equip)
        # 历史归属用于追溯伤害，不能把已经售出的棋子重新放回场上或牌库。
        for seat, board in cls._seat_map(data['boards']).items():
            if (not isinstance(board, dict) or type(board['round']) is not int or not 0 <= board['round'] <= 15
                    or type(board.get('pieces_round', 0)) is not int or not 0 <= board.get('pieces_round', 0) <= board['round']
                    or type(board['shop_level']) is not int or not 0 <= board['shop_level'] <= 255):
                raise ValueError('invalid checkpoint board')
            restored = {k: cls._instance_map(board[k], k) for k in cls.BOARD_MAPS}
            restored.update(round=board['round'], pieces_round=board.get('pieces_round', 0), shop_level=board['shop_level'])
            model.seat_loadouts[seat] = restored
            if board['round'] == model.current_round:
                model.rounds[model.current_round].seat_loadouts[seat] = dict(restored)

    @classmethod
    def _boss_checkpoint(cls, row):
        seen = nlargest(cls.SEEN_LIMIT + 1, row.boss_uplink_seen, key=lambda entry: entry[0])
        floor = row.boss_uplink_seen_floor
        if len(seen) > cls.SEEN_LIMIT:
            floor = max(floor, seen.pop()[0])
        return dict(raw=row.boss_timeline.raw, gaps=sorted(row.boss_timeline.gaps), hp=row.boss_hp, live=row.boss_live_hp,
                    hp_seq=row.boss_live_hp_sequence, rank_seq=row.boss_rank_sequence,
                    totals=row.boss_totals, official=row.boss_official, ended=row.boss_ended,
                    uplink=[[*key, damage] for key, damage in row.boss_uplink.items()],
                    uplink_seqs=list(row.boss_uplink_seqs),
                    uplink_seen=seen, **({'uplink_seen_floor': floor} if floor >= 0 else {}),
                    acked_seqs={k: list(v) for k, v in row.boss_acked_seqs_by_group.items()},
                    observed_seqs=list(row.boss_observed_step_seqs),
                    settlement=row.boss_settlement, ratios=row.boss_ratios,
                    **{k: getattr(row, k) for k in cls.BOSS_SEQS + cls.BOSS_TIMES})

    @classmethod
    def _restore_uplink(cls, row, data):
        def sequences(values, low=0, high=2**31 - 1):
            if not isinstance(values, list) or any(type(n) is not int or not low <= n <= high for n in values):
                raise ValueError('invalid boss sequence set')
            return set(values)

        acked = data['acked_seqs']
        if (not isinstance(acked, dict) or any(k not in ('1', '2') for k in acked)
                or not isinstance(data['uplink'], list) or not isinstance(data['uplink_seen'], list)
                or len(data['uplink_seen']) > cls.SEEN_LIMIT):
            raise ValueError('invalid boss uplink checkpoint')
        row.boss_uplink_seqs = sequences(data['uplink_seqs'])
        row.boss_observed_step_seqs = sequences(data['observed_seqs'], 1, 36000)
        row.boss_acked_seqs_by_group = {int(k): sequences(v) for k, v in acked.items()}
        for entry in data['uplink']:
            if not isinstance(entry, list) or len(entry) != 4 or any(type(n) is not int for n in entry):
                raise ValueError('invalid boss uplink row')
            seat, attacker, source, damage = entry
            key = seat, attacker, source
            if (seat not in range(1, 5) or not -1 <= attacker < 2**31 or source not in range(4)
                    or not 0 < damage < 2**53 or key in row.boss_uplink):
                raise ValueError('invalid boss uplink total')
            row.boss_uplink[key] = damage
        for seq, uid, hits in data['uplink_seen']:
            if (type(seq) is not int or seq not in row.boss_uplink_seqs
                    or uid is not None and (type(uid) is not int or uid not in range(1, 5))
                    or not isinstance(hits, list) or not hits):
                raise ValueError('invalid boss uplink fingerprint')
            for op, params in hits:
                if (type(op) is not int or op != 3 or not isinstance(params, list) or len(params) != 4
                        or any(type(n) is not int or not -(2**31) <= n < 2**31 for n in params)):
                    raise ValueError('invalid boss uplink action')
            row.boss_uplink_seen.add((seq, uid, tuple((op, tuple(params)) for op, params in hits)))
        if 'uplink_seen_floor' in data:
            floor = data['uplink_seen_floor']
            if (type(floor) is not int or floor not in row.boss_uplink_seqs
                    or len(data['uplink_seen']) != cls.SEEN_LIMIT or any(k[0] < floor for k in row.boss_uplink_seen)):
                raise ValueError('invalid boss uplink fingerprint floor')
            row.boss_uplink_seen_floor = floor
        elif len(row.boss_uplink_seen) == cls.SEEN_LIMIT:
            # 旧档只保存最后 256 条指纹，仍可从完整步号集找回已截断的历史段。
            oldest = min(k[0] for k in row.boss_uplink_seen)
            row.boss_uplink_seen_floor = max((s for s in row.boss_uplink_seqs if s < oldest), default=-1)

    @classmethod
    def _restore_boss(cls, model, data):
        row = model.rounds[model.current_round]
        if (row.phase not in ('boss', 'settle') or not model.is_boss_round(model.current_round)
                or not isinstance(data, dict) or not isinstance(data['raw'], list)
                or type(data['ended']) is not bool
                or not isinstance(data['official'], list)):
            raise ValueError('invalid boss checkpoint')
        for k in cls.BOSS_SEQS:
            value = data[k]
            if value is None and k not in ('boss_max_step_seq', 'boss_pre_combat_max_seq'):
                continue
            if type(value) is not int or not 0 <= value <= 36000:
                raise ValueError('invalid boss step')
            setattr(row, k, value)
        for k in cls.BOSS_TIMES:
            value = data[k]
            if value is not None and (type(value) not in (int, float) or not isfinite(value) or value < 0):
                raise ValueError('invalid boss time')
            setattr(row, k, value)
        if (any(data[k] is not None and (type(data[k]) is not int or data[k] < 0) for k in ('hp', 'live'))
                or any(not isinstance(data[k], list) or len(data[k]) != 2 or any(type(n) is not int for n in data[k])
                       for k in ('hp_seq', 'rank_seq'))
                or any(type(hit[k]) is not int for hit in data['official'] for k in ('player', 'identifier', 'damage'))):
            raise ValueError('invalid boss observations')
        row.boss_hp, row.boss_live_hp = data['hp'], data['live']
        row.boss_live_hp_sequence, row.boss_rank_sequence = tuple(data['hp_seq']), tuple(data['rank_seq'])
        row.boss_totals = cls._seat_map(data['totals'])
        row.boss_settlement = cls._seat_map(data['settlement'])
        row.boss_ratios = cls._seat_map(data['ratios'])
        if (any(type(v) is not int or not 0 <= v < 2**31
                for values in (row.boss_totals, row.boss_settlement) for v in values.values())
                or any(type(v) not in (int, float) or not 0 <= v <= 1 for v in row.boss_ratios.values())):
            raise ValueError('invalid boss settlement')
        cls._restore_uplink(row, data)
        row.boss_official, row.boss_ended = data['official'], data['ended']
        if row.boss_live_hp == 0 or row.boss_kill_seq:
            model.defeated_boss_rounds.add(model.current_round)
        # 起点由原始无伤/首伤序列重新推导，不信任已抽稀的峰值。
        raw = []
        for tick, total in data['raw']:
            if (type(tick) is not int or type(total) is not int or tick < 0 or total < 0
                    or raw and tick <= raw[-1][0]):
                raise ValueError('invalid boss timeline')
            raw.append((tick, total))
        gaps = data.get('gaps', [])
        ticks = {t for t, _ in raw[1:]}
        if not isinstance(gaps, list) or any(type(t) is not int or t not in ticks for t in gaps):
            raise ValueError('invalid boss timeline gaps')
        row.boss_timeline.gaps = set(gaps)
        row.align_boss_timeline(raw)
        row.boss_timeline.interrupt()

    def __init__(self, path):
        self.path = Path(path)
        self.key = self.pending = self.up_seq = self.down_seq = None
        self.write_stage = None
        self.next_write = 0
        self.dirty = False
        try:
            data = json.loads(self.path.read_bytes())
            local, remote = data['flow']
            if any(not isinstance(endpoint, list) or len(endpoint) != 2 or not isinstance(endpoint[0], str) or not endpoint[0]
                   or type(endpoint[1]) is not int or not 0 < endpoint[1] <= 65535 for endpoint in (local, remote)):
                raise ValueError('invalid checkpoint flow')
            self.key = (tuple(local), tuple(remote))
            match = data['match_key']
            model = MatchStats()
            if match is None:
                seat = data['seat']
            else:
                stage, seed, players, seat = match
                if (not isinstance(stage, str) or type(seed) is not int or not seed
                        or not isinstance(players, list) or not players
                        or any(not isinstance(pair, list) or len(pair) != 2 or type(pair[0]) is not int
                               or pair[0] not in range(1, 5) or not isinstance(pair[1], str) for pair in players)
                        or len(dict(players)) != len(players)):
                    raise ValueError('invalid checkpoint identity')
                match = (stage, seed, tuple(map(tuple, players)), seat)
                model.stage_id = stage
                model.set_players(dict(players))
            number = data['round']
            self.down_seq = data.get('down_seq')
            if (data['v'] != 1 or not 0 <= time() - data['saved'] <= self.TTL
                    or type(seat) is not int or seat not in range(1, 5)
                    or type(number) is not int or number not in range(1, 16)
                    or not isinstance(data['phase'], str) or data['phase'] in ('end', 'ended', 'loading')
                    or not isinstance(data['config'], dict) or not isinstance(data['config']['mode_id'], str)
                    or not isinstance(data['squads'], dict) or not isinstance(data['plan'], list)
                    or any(seq is not None and (type(seq) is not int or not 0 <= seq < 2**32)
                           for seq in (data['up_seq'], self.down_seq))):
                raise ValueError('inactive checkpoint')
            model.battle_config = data['config']
            for s, slots in data['squads'].items():
                if (s not in ('1', '2', '3', '4') or not isinstance(slots, list)
                        or any(not isinstance(slot, dict) or not isinstance(slot['bonds'], list)
                               or any(not isinstance(b, str) for b in slot['bonds'])
                               or any(not isinstance(slot[k], str) for k in ('char_id', 'chess_id', 'tmpl_id',
                                                                            'cultivate_id', 'uniequip_id'))
                               or any(type(slot[k]) is not int for k in ('potential', 'skill_index', 'slot_type'))
                               or type(slot['is_banned']) is not bool for slot in slots)):
                    raise ValueError('invalid squad')
                model.squads[int(s)] = slots
            for r, action, enemy, row in data['plan']:
                if (type(r) is not int or r not in range(1, 16) or type(action) is not int or not isinstance(enemy, str)
                        or type(row['count']) is not int or type(row['seen_round']) is not int
                        or type(row['enemy_type']) is not int or not isinstance(row['sources'], list)
                        or any(not isinstance(source, str) for source in row['sources'])):
                    raise ValueError('invalid forecast')
                model.spawn_plan[r, action, enemy] = row
            model.set_phase(number, data['phase'])
            self._restore_instances(model, data)
            if 'boss' in data:
                self._restore_boss(model, data['boss'])
            model.ledger.restore(data['ledger'], seat, None)
            if (model.ledger.row and (model.ledger.row['stage'] == 'end' or model.ledger.row['r'] > number)
                    or model.ledger.shop and (model.ledger.shop['seat'] != seat or model.ledger.shop['round'] != number)):
                raise ValueError('inconsistent checkpoint')
            model.ledger.snapshot(model.battle_config['mode_id'])
            self.up_seq = data['up_seq']
            self.pending = (data['saved'], match, model, {})
        except FileNotFoundError:
            pass
        except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError, OverflowError):
            self.clear()

    def clear(self):
        self.key = self.pending = self.up_seq = self.down_seq = None
        self.write_stage = None
        self.dirty = False
        try:
            self.path.unlink(missing_ok=True)
        except OSError:
            print('PRTS_CHECKPOINT_CLEAR_FAILED', file=sys.stderr, flush=True)

    def observe_segment(self, key, conn, segment, direction) -> bool:
        if key != self.key:
            return True
        if self.down_seq is not None and direction == 'down' and segment.payload and not segment.syn:
            # 首段倒退时不能初始化重组流，也不能让旧终局清掉仍有效的候选。
            if ((segment.seq - self.down_seq) & 0xffffffff) >= 0x80000000:
                return False
            self.down_seq = None
        if segment.fin or segment.rst or segment.syn:
            self.clear()
        elif self.up_seq is not None and direction == 'up' and segment.payload:
            # 只继承已对齐、无半帧且字节序号连续的上行边界。315 本身仍不是锚点。
            if segment.npcap and conn.streams['up'].next_seq is None and self.up_seq == segment.seq:
                conn.decoder._streams['up'].aligned = True
            self.up_seq = None
        return True

    @staticmethod
    def _merge_boss_totals(target, totals):
        for player, damage in totals.items():
            if player in range(1, 5) and damage > target.get(player, 0):
                target[player] = damage

    def resume(self, key, conn, mid, event):
        if not self.pending:
            return False
        saved, match, model, runtime = self.pending
        seat = model.ledger.seat
        row = model.rounds[model.current_round]
        phase = row.phase
        boss = phase in ('boss', 'settle') and model.is_boss_round(model.current_round)
        boss_end = mid == 302 and boss and event.get('round') == model.current_round
        if (key != self.key or not conn.npcap or not 0 <= time() - saved <= self.TTL
                or mid == 300 or event.get('phase') == 'loading'
                or (event.get('phase') == 'end' and not boss_end)
                or event.get('player_status', {}).get(seat, {}).get('connection') == 3):
            self.clear()
            return False
        if mid == 310 and boss:
            # 310 没有轮号，只在候选中暂存累计；不认领连接、不启动计时。
            self._merge_boss_totals(runtime, event['runtime'])
            return False
        boss_step = mid in (344, 348) and phase == 'boss' and any(
            op in (8, 9, 20) for _, actions in event['steps'] for op, _ in actions)
        if mid == 341 and phase == 'boss' and event['uid'] == seat:
            boss_step = any(op == 3 and len(params) == 4 and 0 < params[0] < MAX_UPLINK_HIT_DAMAGE
                            and params[3] == seat for _, actions in event['steps'] for op, params in actions)
        if not boss_step and mid not in (302, 306, 354, 311, 313):
            return False
        number = (model.current_round if boss_step else
                  event['preparation'][2] if mid in (306, 354) else event['round'])
        if (not model.current_round <= number <= 15
                or mid in (306, 354) and event['preparation'][0] not in range(1, 5)
                or mid == 354 and event['preparation'][0] != seat):
            self.clear()
            return False
        if mid == 306 and event['preparation'][0] != seat:
            return False
        if number == model.current_round:
            ledger = model.ledger
            incoming = next((s for s in event.get('shops', ()) if s['seat'] == seat and s['round'] == number), None)
            next_phase = 'prep' if mid in (306, 354) else event.get('phase')
            backwards = (next_phase in ledger.PREP and phase in (*ledger.FIGHT, 'settle')
                         or phase == 'settle' and next_phase in ledger.FIGHT
                         or phase == 'assist' and next_phase == 'self'
                         or phase == 'prep' and next_phase == 'special_prep')
            rolled_back = incoming and ledger.shop and (
                incoming['spent_total'] < ledger.shop['spent_total']
                or incoming['refresh_seq'] < ledger.shop['refresh_seq'])
            reset_opening = (number == 1 and next_phase in ledger.PREP and incoming and not incoming['spent_total']
                             and ledger.row and any(tx['a'] in ('buy_op', 'buy_equip') or tx.get('d', 0) < 0
                                                    for tx in ledger.row['tx']))
            if backwards or rolled_back or reset_opening:
                self.clear()
                return False
            if boss:
                self._merge_boss_totals(row.boss_totals, runtime)
                incoming_row = conn.model.rounds.get(number)
                if incoming_row:
                    self._merge_boss_totals(row.boss_totals, incoming_row.boss_totals)
        self.pending = None
        model.ledger.unassigned = conn.model.ledger.unassigned
        model.ledger.stream = conn.generation
        model.spawn_plan.update(conn.model.spawn_plan)
        conn.match_key, conn.player, conn.model = match, seat, model
        conn.last_phase = (model.current_round, phase)
        if phase == 'boss':
            conn.boss_round = model.current_round
        return True

    @staticmethod
    def _checkpoint_stage(conn):
        model = conn.model
        if (not conn.in_progress() or conn.phase_broken or conn.match_key is not None and not conn.match_key[1]
                or conn.player not in range(1, 5) or model.ledger.closed):
            return None
        # 下行缺口只撤销实时阶段，检查点仍可沿用本局最后一次有效观测。
        number = max(model.current_round, max(model.rounds, default=0))
        if number not in range(1, 16):
            return None
        row = model.rounds.get(number)
        if model.current_round == number:
            for stage in (conn.last_phase, conn.provisional_phase):
                if stage and stage[0] == number:
                    return None if stage[1] in ('end', 'ended', 'loading') else stage
        if not row or row.phase in ('end', 'ended', 'loading') or (row.phase == 'boss' and row.boss_ended):
            return None
        return number, row.phase

    def sync(self, current, *, force=False):
        if self.pending:
            if time() - self.pending[0] > self.TTL:
                self.clear()
            return
        if not current:
            return
        key, conn = current
        model = conn.model
        stage = self._checkpoint_stage(conn)
        if stage is None:
            if self.key:
                self.clear()
            return
        if not force and not self.dirty:
            return
        now = monotonic()
        if not force and stage == self.write_stage and now < self.next_write:
            return
        self.write_stage = stage
        self.next_write = now + 2.0
        self.dirty = False
        up = conn.decoder._streams['up']
        stream = conn.streams['up']
        down_seq = conn.streams['down'].next_seq
        aligned = up.aligned and not up.pending and not stream.pending
        # 错过开场 300 时只存已确认的本席，不伪造种子或跨连接身份。
        match = (*conn.match_key[:3], conn.player) if conn.match_key is not None else None
        equip_owners = {}
        for inst, (seat, ident, equip) in model.instance_owners.items():
            if equip:
                equip_owners.setdefault(seat, {})[inst] = ident
        boards = {seat: dict(round=board.get('round', 0), pieces_round=board.get('pieces_round', 0),
                             shop_level=board.get('shop_level', 0),
                             **{k: board.get(k, {}) for k in self.BOARD_MAPS})
                  for seat, board in model.seat_loadouts.items()}
        data = dict(v=1, saved=time(), flow=key, match_key=match, seat=conn.player,
                    round=stage[0], phase=stage[1],
                    config={'mode_id': '', **model.battle_config}, squads=model.squads, ledger=model.ledger.checkpoint(),
                    piece_history=model.seat_piece_history, equip_owners=equip_owners, boards=boards,
                    plan=[[*k, row] for k, row in model.spawn_plan.items()],
                    up_seq=stream.next_seq % (1 << 32) if aligned else self.up_seq)
        if down_seq is not None:
            data['down_seq'] = down_seq & 0xffffffff
        elif self.down_seq is not None and key == self.key:
            data['down_seq'] = self.down_seq
        if stage[1] in ('boss', 'settle') and model.is_boss_round(stage[0]):
            data['boss'] = self._boss_checkpoint(model.rounds[stage[0]])
        tmp = self.path.with_suffix(f'.{os.getpid()}.tmp')
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tmp.open('w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.path)
            self.key = key
        except OSError:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
            print('PRTS_CHECKPOINT_WRITE_FAILED', file=sys.stderr, flush=True)


def print_event(value: dict) -> None:
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)


def self_check() -> None:
    enemy = enemy_template("enemy_10001_trslim")
    if not enemy or not isinstance(Analyzer().snapshot().get("rounds"), dict):
        raise RuntimeError("本地战报资源不完整")
    print("PRTS_BATTLE_REPORT_READY")


def _enable_dpi_awareness() -> None:
    if not hasattr(ct, "windll"):
        return
    try:
        set_ctx = ct.windll.user32.SetProcessDpiAwarenessContext
        if hasattr(set_ctx, "argtypes"):
            set_ctx.argtypes = [ct.c_void_p]
            set_ctx.restype = ct.c_int
        if set_ctx(ct.c_void_p(-4)):
            return
    except Exception:
        pass
    try:
        set_aware = ct.windll.shcore.SetProcessDpiAwareness
        if hasattr(set_aware, "argtypes"):
            set_aware.argtypes = [ct.c_int]
            set_aware.restype = ct.c_long
        if set_aware(2) == 0:
            return
    except Exception:
        pass
    try:
        ct.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


def serve() -> None:
    _enable_dpi_awareness()
    sys.stdout.reconfigure(encoding="utf-8")
    if not ct.windll.shell32.IsUserAnAdmin():
        print_event({"kind": "status", "status": "permission"})
        return
    stopped = Event()

    def stop_with_parent() -> None:
        try:
            # 不持有 Python 缓冲流的锁，采集异常也能直接退出。
            os.read(sys.stdin.fileno(), 1)
        except OSError:
            pass
        finally:
            stopped.set()

    Thread(target=stop_with_parent, daemon=True).start()
    last_status = ""
    last_source: dict | None = None

    def status(value: str) -> None:
        nonlocal last_status
        if value != last_status:
            print_event({"kind": "status", "status": value})
            last_status = value

    def source(payload: dict) -> None:
        nonlocal last_source
        event = {
            "kind": "source",
            "client": payload.get("client", "none"),
            "mumuWindow": payload.get("mumuWindow"),
        }
        if payload.get("windowTarget"):
            event["windowTarget"] = payload["windowTarget"]
        if event != last_source:
            print_event(event)
            last_source = event

    inspector = PcBattleInspector()
    deferred_stats = DeferredStats()
    try:
        results = segments(stopped, status, on_source=source, deferred_stats=deferred_stats)
        collect_reports(results, stopped, status, inspector=inspector, deferred_stats=deferred_stats,
                        checkpoint_path=os.environ.get('PRTS_BATTLE_CHECKPOINT'))
    finally:
        inspector.close()


def collect_reports(results, stopped: Event, status, *, inspector: PcBattleInspector | None = None,
                    deferred_stats: DeferredStats | None = None, checkpoint_path=None) -> None:
    checkpoint = BattleCheckpoint(checkpoint_path) if checkpoint_path else None
    analyzer = Analyzer(checkpoint=checkpoint)
    queue = deferred_stats if deferred_stats is not None else DeferredStats()
    telemetry_coord = ArenaTelemetryCoordinator()
    last_report = None
    last_count = -1
    last_progress = None
    last_telemetry_tick = -1
    next_report = 0.0
    next_inspector_poll = 0.0
    next_diagnostics = 0.0
    next_recovery = 0.0
    payloads = {"up": 0, "down": 0}
    payload_bytes = {"up": 0, "down": 0}
    round_count = 0
    report_details = (0, 0, 0)
    failures = 0
    processing_errors = 0
    data_errors = (ValueError, TypeError, KeyError, IndexError, OverflowError)

    def poll_inspector(force: bool = False) -> bool:
        nonlocal next_inspector_poll, last_telemetry_tick
        if inspector is None:
            return False
        now = monotonic()
        if not force and now < next_inspector_poll:
            return False
        next_inspector_poll = now + 0.25
        conn = analyzer.current[1] if analyzer.current and not analyzer.current[1].closed else None
        in_stronghold = conn is not None
        mode_id = str(conn.model.battle_config.get("mode_id") or "") if conn else ""
        round_no = conn.model.current_round if conn else 0
        phase = (
            conn.last_phase[1] if conn and conn.last_phase
            else (conn.provisional_phase[1] if conn and conn.provisional_phase else "")
        )
        frame = inspector.poll()
        snap = telemetry_coord.accept_battle_frame(
            frame,
            in_stronghold=in_stronghold,
            match_serial=conn.serial if conn else None,
            mode_id=mode_id,
            round_number=round_no,
            phase=phase,
        )
        new_tick = snap["logic_tick"] if snap else -1
        changed = new_tick != last_telemetry_tick
        last_telemetry_tick = new_tick
        return changed

    def send_report(force: bool = False, idle: bool = False, telemetry_changed: bool = False) -> None:
        nonlocal last_count, last_progress, next_report, last_report, round_count, report_details
        now = monotonic()
        if not analyzer.current:
            if inspector is not None:
                solo = telemetry_coord.build_solo_report(inspector.status)
                if solo is not None:
                    encoded = json.dumps({"kind": "report", "report": solo}, ensure_ascii=False, allow_nan=False)
                    if encoded != last_report:
                        print(encoded, flush=True)
                        last_report = encoded
                    return
                if last_report is not None:
                    print_event({"kind": "report", "report": None})
                    last_report = None
            return
        conn = analyzer.current[1]
        model = conn.model
        banned_units_sig = tuple(
            (
                seat,
                tuple(
                    (str(item.get("bond_id") or ""), tuple(item.get("chess_identifiers") or ()))
                    for item in items
                ),
            )
            for seat, items in sorted(model.banned_units.items())
        )
        active = model.rounds.get(model.current_round)
        is_terminal_for_trace = bool(conn.closed or conn.trace_scene_ended or conn.player in model.eliminated or
                                     (model.defeated_boss_rounds and model.expected_boss_rounds()[-1] in model.defeated_boss_rounds))
        progress = (conn.generation, conn.closed, conn.serial, conn.player, model.current_round, is_terminal_for_trace,
                    conn.last_phase, conn.provisional_phase, conn.last_state, len(model.rounds), model.banned_bonds,
                    banned_units_sig, conn.player in model.ban_roster_seats,
                    tuple(sorted(model.shop_levels.items())), tuple(sorted(model.streaks.items())),
                    len(active.realtime_self_escapes) if active else 0,
                    len(active.realtime_help_escapes) if active else 0, bool(active and active.boss_ended),
                    tuple(sorted(model.defeated_boss_rounds)), len(model.broadcast_milestones),
                    analyzer.report_events[311], analyzer.report_events[313],
                    len(model.squads), len(model.seat_loadouts), model.loadout_revision, tuple(sorted(model.player_game_states.items())),
                    tuple(sorted(model.player_conn_states.items())), model.prep_force_end_ts,
                    model.reminders.get(conn.player), model.bond_stacks_revision, model.ledger.revision, last_telemetry_tick)
        if progress == last_progress and not telemetry_changed and (analyzer.message_count == last_count or (not force and now < next_report)):
            return
        if conn.closed and last_report is None and last_progress and last_progress[:3] == progress[:3]:
            return  # This closed match was already emitted and cleared.
        if not (last_report or model.rounds or model.battle_config or model.banned_bonds or model.banned_units or force or idle):
            # 同一批数据里的初始预告和场景合并显示；即使缺场景，空闲时也会发出预告。
            return
        last_count = analyzer.message_count
        last_progress = progress
        next_report = now + (0.10 if conn.last_phase and conn.last_phase[1] == 'boss' else 0.25)
        report = telemetry_coord.enrich_report(
            analyzer.snapshot(include_prep_trace=is_terminal_for_trace),
            inspector.status if inspector is not None else "standby",
        )
        rounds = report["rounds"]
        round_count = len(rounds)
        report_details = (
            sum(row["phase"] not in ("", "other") for row in rounds.values()),
            sum(wave["planned"] is not None for row in rounds.values()
                for wave in row.get("wave_power", {}).get("rows", ())),
            len(report["spawn_plan"]),
        )
        if round_count or report["spawn_plan"] or report["battle_config"]:
            report['round_ledger']['segment'] = model.ledger.segment
            capture = report["capture"]
            report["capture"] = {
                key: capture[key]
                for key in ("match", "round", "phase", "state", "self", "self_basis")
                if key in capture
            }
            if active and active.self_finish_seen:
                report["capture"]["finishedRound"] = model.current_round
            if conn.match_key and conn.match_key[1]:
                # Opaque local identity survives worker restart and spectator seat changes.
                # Do not send roster identifiers, seed, socket or generation to the UI.
                identity = json.dumps(conn.match_key[:2], separators=(",", ":"))
                report["capture"]["continuity"] = hashlib.sha256(identity.encode()).hexdigest()[:32]
            # Keep display names only in the local renderer feed; diagnostics contain counts, not names.
            encoded = json.dumps({"kind": "report", "report": report}, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
            if encoded != last_report:
                print(encoded, flush=True)
                last_report = encoded
            if not conn.closed:
                return
        if last_report is not None:
            print_event({"kind": "report", "report": None})
            last_report = None
        round_count = 0
        report_details = (0, 0, 0)

    def send_diagnostics(force: bool = False) -> None:
        nonlocal next_diagnostics
        now = monotonic()
        if not force and now < next_diagnostics:
            return
        next_diagnostics = now + 2.0
        print("PRTS_REPORT_DIAG", payloads["down"], payloads["up"], analyzer.wire_ordinal,
              analyzer.message_count, round_count, analyzer.parse_errors, analyzer.reassembly_errors,
              analyzer.waiting_streams, file=sys.stderr, flush=True)
        print("PRTS_REPORT_DETAIL", *(analyzer.report_events[key] for key in (300, 302, 303, 311, 313)),
              analyzer.scene_candidate_rejections, *report_details, processing_errors,
              file=sys.stderr, flush=True)
        conn = analyzer.current[1] if analyzer.current else None
        active_normal_plans = active_future_plans = 0
        if conn and not conn.closed:
            for (number, action, enemy), row in conn.model.spawn_plan.items():
                if enemy and (action is None or action >= 0) and row['count'] > 0:
                    active_normal_plans += 1
                    active_future_plans += number > conn.model.current_round
        print("PRTS_REPORT_WAVE_V1", queue.deferred_enqueued, queue.deferred_evicted,
              queue.deferred_expired, queue.deferred_claimed, analyzer.tcp_gap_resumes,
              analyzer.report_events[303], analyzer.plan_303_transferred, analyzer.plan_303_rollover_blocked,
              active_normal_plans, active_future_plans, file=sys.stderr, flush=True)
        print("PRTS_REPORT_BYTES", payload_bytes["down"], payload_bytes["up"], file=sys.stderr, flush=True)
        print("PRTS_REPORT_BOSS", *(analyzer.boss_events[key] for key in
              ("phase", "terminal", "runtime", "rank", "ratio", "unassigned", "inferred")), file=sys.stderr, flush=True)
        unknown = []
        for key, count in analyzer.unknown.most_common(12):
            direction, message_id = key.split(" ", 1)
            unknown.extend((0 if direction == "down" else 1, int(message_id), count))
        print("PRTS_REPORT_UNKNOWN", *unknown, file=sys.stderr, flush=True)
        if conn is not None and conn.model.seat_loadouts:
            bond_tokens = []
            for seat in sorted(conn.model.seat_loadouts):
                if seat not in range(1, 5):
                    continue
                raw_bonds = [
                    str(b).lower()
                    for b in (conn.model.seat_loadouts[seat].get("raw_bonds") or ())
                    if isinstance(b, str) and len(b) == 14 and all(ch in "0123456789abcdefABCDEF" for ch in b)
                ][:26]
                if raw_bonds:
                    bond_tokens.append(f"{seat}:{','.join(raw_bonds)}")
            if bond_tokens:
                print("PRTS_REPORT_BONDS", *bond_tokens, file=sys.stderr, flush=True)

    try:
        for result in results:
            messages = analyzer.message_count
            parse_errors_before = analyzer.parse_errors
            try:
                if result is None:
                    now = monotonic()
                    if now >= next_recovery:
                        next_recovery = now + 0.25
                        analyzer.resume_acknowledged_gaps(now)
                elif isinstance(result, RetiredConnections):
                    analyzer.retire_connections(result.keys)
                else:
                    segment, direction = result
                    if segment.payload:
                        payloads[direction] += 1
                        payload_bytes[direction] += len(segment.payload)
                    analyzer.accept(segment, direction)
            except data_errors:
                failures += 1
                processing_errors += 1
            else:
                if analyzer.message_count > messages:
                    failures = 0
                # 仅累计已对齐卫戍帧的协议解析错误，避免非卫戍连接（HTTPS/本地代理）TCP 缓冲重置误判为协议不兼容并杀死采集进程。
                failures += analyzer.parse_errors - parse_errors_before
            if failures >= 20:
                status("incompatible")
                break
            if checkpoint:
                checkpoint.sync(analyzer.current)
            telemetry_changed = poll_inspector()
            send_report(idle=result is None, telemetry_changed=telemetry_changed)
            send_diagnostics()
    except OSError:
        if not stopped.is_set():
            status("unavailable")
    except data_errors:
        status("incompatible")
    finally:
        if checkpoint:
            checkpoint.sync(analyzer.current, force=True)
    if not stopped.is_set():
        try:
            send_report(force=True)
        except data_errors:
            status("incompatible")
        send_diagnostics(force=True)
