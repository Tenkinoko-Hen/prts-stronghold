// 青逝痕 Tenkinoko 制作
import { mapBondIdToCovenant } from './covenantBonds';
import { maxRoundForMode } from './battleBanSync';

type Observation = number | null;
type Bounty = { inst: Observation; enemy_id: string; coin: number; status: 'pending' | 'confirmed' | 'escaped' };
export interface RoundEconomy {
  mlynar?: number;
  greed_normal?: number;
  greed_gold?: number;
  thrifty_normal?: number;
  thrifty_gold?: number;
  lee_normal?: boolean;
  lee_gold?: boolean;
  sold_next_1?: number;
  sold_next_2?: number;
  bounties?: Bounty[];
  vision_active?: boolean;
  vision_auto_stacker?: boolean;
  vision_combat_crossed?: boolean;
  vision_start?: number;
  vision_open?: number;
  unknown_bonus?: boolean;
  gap_at?: number;
}

type ItemFields = [delta: number, balance: number, id: number, name: string, grade: -1 | 0 | 1];
type Transaction = [1 | 2 | 4, ...ItemFields] | [3, ...ItemFields, gear: 0 | 1]
  | [5, ...ItemFields, consumed: 0 | 1, target: string] | [6 | 7 | 12, number, number]
  | [8 | 9, number, number, level: number] | [10 | 11, number];
type Bond = [id: string, start: Observation, open: Observation, peak?: number, permanent?: number, temporary?: number];
// 归档保留原始紧凑元组，只对正在看的回合解码，避免历史预热时展开整库流水。
type PackedRound = [
  r: number, stage: string, fighting: 0 | 1, alive: 0 | 1 | null, start: Observation, end: Observation,
  spent: Observation, upgrade: Observation, refresh: Observation, receipt: Observation,
  transactions: Transaction[], bonds: Bond[], econ: RoundEconomy,
];
export interface RoundLedger {
  v: 2;
  seat: number | null;
  segment?: string;
  joined?: { round: number; prefix: number; gap?: boolean };
  mode_id: string;
  strategist_band_id: string;
  strategist_skill_id: string;
  mid_join: boolean;
  thrifty_dolls: { normal: number; gold: number };
  rounds: PackedRound[];
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const observed = (n: unknown) => n === null || count(n);
const bit = (n: unknown) => n === 0 || n === 1;
function validTx(t: unknown) {
  if (!Array.isArray(t) || !count(t[0]) || t[0] < 1 || t[0] > 12) return false;
  const code = t[0];
  if (code === 10 || code === 11) return t.length === 2 && count(t[1]);
  if (!Number.isSafeInteger(t[1]) || !count(t[2])) return false;
  if (code === 8 || code === 9) return t.length === 4 && count(t[3]);
  if (code >= 6) return t.length === 3;
  if (!count(t[3]) || typeof t[4] !== 'string' || !(bit(t[5]) || t[5] === -1)) return false;
  if (code === 5) return t.length === 8 && bit(t[6]) && typeof t[7] === 'string';
  return code === 3 ? t.length === 7 && bit(t[6]) : t.length === 6;
}

function validRound(row: unknown): row is PackedRound {
  if (!Array.isArray(row) || row.length !== 13) return false;
  const [r, stage, fighting, alive, , , , , , , tx, bonds, econ] = row;
  return count(r) && r >= 1 && r <= 15 && typeof stage === 'string' && bit(fighting)
    && (alive === null || bit(alive)) && row.slice(4, 10).every(observed)
    && Array.isArray(tx) && tx.every(validTx)
    && Array.isArray(bonds) && bonds.every(b => Array.isArray(b) && typeof b[0] === 'string'
      && observed(b[1]) && observed(b[2]) && (b.length === 3 || (b.length === 6 && b.slice(3).every(count))))
    && econ != null && typeof econ === 'object' && !Array.isArray(econ)
    && Object.entries(econ).every(([key, value]) => {
      if (key === 'gap_at') return count(value) && value <= tx.length;
      if (key === 'bounties') return Array.isArray(value) && value.every(b => b && count(b.coin)
        && typeof b.enemy_id === 'string' && observed(b.inst) && ['pending', 'escaped', 'confirmed'].includes(b.status));
      return ['vision_active', 'vision_auto_stacker', 'vision_combat_crossed', 'lee_normal', 'lee_gold', 'unknown_bonus'].includes(key)
        ? typeof value === 'boolean' : count(value);
    });
}

export function readRoundLedger(raw: unknown): RoundLedger | undefined {
  const ledger = raw as RoundLedger | null;
  if (ledger?.v !== 2 || !Array.isArray(ledger.rounds)) return undefined;
  if (!ledger.rounds.length) return ledger;
  if (ledger.seat == null || ledger.seat === 0) return { ...ledger, seat: null, rounds: [] };
  if (![1, 2, 3, 4].includes(ledger.seat)
    || typeof ledger.mode_id !== 'string' || typeof ledger.strategist_band_id !== 'string'
    || typeof ledger.mid_join !== 'boolean' || !ledger.rounds.every(validRound)) return undefined;
  return ledger;
}

export function ledgerWaitText(ledger: RoundLedger | undefined, round: number) {
  if (ledger && !ledger.rounds.length) return round > 1
    ? '当前对局为中途接入，待确认本席操作后开始记录明细' : '等待本回合明细采集';
}

// 同一实例的逃逸证据优先于击破；备战期尚无实例的候选则以开战快照为准。
function mergeSettlement(old: PackedRound, next: PackedRound, stale: boolean): RoundEconomy {
  const prev = old[12], econ = next[12];
  const merged = { ...econ };
  if (prev.unknown_bonus) merged.unknown_bonus = true;
  if (prev.gap_at != null) merged.gap_at = prev.gap_at;
  if (prev.vision_combat_crossed) merged.vision_combat_crossed = true;
  for (const key of ['mlynar', 'vision_start', 'greed_normal', 'greed_gold',
    'sold_next_1', 'sold_next_2', 'thrifty_normal', 'thrifty_gold'] as const) {
    if (prev[key] != null && (stale || econ[key] == null)) merged[key] = prev[key];
  }
  // v2 不写默认 false。稀疏帧的缺项不是出售证据，库存交易或后续完整阶段才可撤销。
  const inventoryChanged = next[10].slice(old[10].length).some(tx => tx[0] <= 5);
  const newSnapshot = old[1] !== next[1] && next[5] != null && next[6] != null;
  if (stale || (!inventoryChanged && !newSnapshot)) {
    for (const key of ['lee_normal', 'lee_gold', 'vision_auto_stacker'] as const) {
      if (prev[key] && (stale || econ[key] == null)) merged[key] = true;
    }
  }
  // 旧帧可能连同远见开关一起缺失；开战时不能用休整中的层数冒充开战实测。
  if (prev.vision_active && (stale || (econ.vision_active == null && econ.vision_open !== 0))) merged.vision_active = true;
  if (prev.vision_open != null && (stale || (econ.vision_open == null && old[1] === next[1]))) {
    merged.vision_open = prev.vision_open;
  }
  if (stale && !isPrep(old[1]) && merged.bounties) merged.bounties = merged.bounties.filter(b => b.inst != null);
  for (const bounty of prev.bounties ?? []) {
    const entries = merged.bounties ?? [];
    if (bounty.inst == null) {
      if (isPrep(stale ? old[1] : next[1]) && !entries.some(b => b.enemy_id === bounty.enemy_id)) {
        merged.bounties = [...entries, bounty];
      }
      continue;
    }
    const current = entries.find(b => b.inst === bounty.inst);
    if (!current) merged.bounties = [...entries, bounty];
    else if (bounty.status !== 'pending' && (current.status === 'pending' || (bounty.status === 'escaped' && current.status !== 'escaped'))) {
      merged.bounties = entries.map(b => b === current ? bounty : b);
    }
  }
  return merged;
}

function mergeRound(old: PackedRound, next: PackedRound): PackedRound {
  const latePrep = !isPrep(old[1]) && isPrep(next[1]);
  const stale = latePrep || old[10].length > next[10].length;
  const row: PackedRound = [...next];
  if (latePrep || old[1] === 'end' || (old[1] === 'settle' && next[2])) {
    row[1] = old[1];
    row[2] = old[2];
  }
  row[3] = latePrep ? old[3] : next[3] ?? old[3];
  row[4] = next[4] ?? old[4];
  for (const i of [5, 6, 7, 8] as const) row[i] = stale ? old[i] ?? next[i] : next[i] ?? old[i];
  row[9] = next[9] ?? old[9];
  if (old[10].length > next[10].length) row[10] = old[10];
  const bonds = new Map(next[11].map(b => [b[0], b]));
  for (const previous of old[11]) {
    const [id, start, open, peak] = previous;
    const current = bonds.get(id);
    if (!current) {
      bonds.set(id, previous);
      continue;
    }
    // 峰值及其同刻永久/临时分量不可拆开取最大值。
    const bond: Bond = [...(peak != null && peak > (current[3] ?? -1) ? previous : current)];
    bond[1] = current[1] ?? start;
    bond[2] = stale ? open ?? current[2] : current[2] ?? open;
    bonds.set(id, bond);
  }
  row[11] = [...bonds.values()];
  row[12] = mergeSettlement(old, next, stale);
  return row;
}

// 新进程从半轮开始时，以首次实测交易的前值校验接点。后续快照用固定前缀，
// 不按交易内容去重：两次同价购买、免费刷新等都可能有相同的元组。
function joinSegment(previous: RoundLedger, incoming: RoundLedger, old: PackedRound, next: PackedRound): RoundLedger['joined'] {
  if (next[4] != null || !incoming.mid_join) return;
  if (previous.segment === incoming.segment && previous.joined?.round === next[0]) return previous.joined;
  if (!incoming.segment || previous.segment === incoming.segment || old[5] == null || !old[10].length) return;
  const first = next[10].find(tx => tx.length >= 3);
  const balance = first?.[2] == null ? next[5] : first[2] - first[1];
  if (old[6] != null && next[6] != null && next[6] < old[6]) return;
  if (balance !== old[5]) {
    // 两段身份独立且累计支出确实前进，保留两段实测值，缺口不生成交易。
    if (!previous.segment || old[6] == null || next[6] == null || next[6] <= old[6]) return;
    return { round: next[0], prefix: old[10].length, gap: true };
  }
  return { round: next[0], prefix: old[10].length };
}

export function mergeRoundLedger(previous?: RoundLedger, incoming?: RoundLedger): RoundLedger | undefined {
  if (!previous?.rounds.length) return incoming ?? previous;
  if (!incoming?.rounds.length || previous.seat !== incoming.seat) return previous;
  const oldLast = previous.rounds.at(-1)!;
  if (incoming.rounds.at(-1)![0] < oldLast[0]) return previous;
  const rows = new Map(incoming.rounds.map(row => [row[0], row]));
  let joined = incoming.joined;
  let changed = false;
  for (const old of previous.rounds) {
    let next = rows.get(old[0]);
    if (!next) {
      rows.set(old[0], old);
      changed = true;
      continue;
    }
    if (next === old) continue;
    if (next === incoming.rounds[0] && !incoming.joined) {
      joined = joinSegment(previous, incoming, old, next);
      if (joined) {
        const combined: PackedRound = [...next];
        combined[10] = [...old[10].slice(0, joined.prefix), ...next[10]];
        if (joined.gap) combined[12] = { ...next[12], unknown_bonus: true, gap_at: joined.prefix };
        else if (next[12].gap_at != null) combined[12] = { ...next[12], gap_at: joined.prefix + next[12].gap_at };
        next = combined;
      }
    }
    rows.set(old[0], mergeRound(old, next));
    changed = true;
  }
  if (!changed && (incoming.mode_id || !previous.mode_id) && (incoming.strategist_band_id || !previous.strategist_band_id)
    && (incoming.strategist_skill_id || !previous.strategist_skill_id)) return incoming;
  return { ...incoming, ...(joined ? { joined } : {}), mid_join: previous.mid_join && incoming.mid_join,
    mode_id: incoming.mode_id || previous.mode_id,
    strategist_band_id: incoming.strategist_band_id || previous.strategist_band_id,
    strategist_skill_id: incoming.strategist_skill_id || previous.strategist_skill_id,
    rounds: [...rows.values()].sort((a, b) => a[0] - b[0]) };
}

const isPrep = (phase: string) => phase === 'prep' || phase === 'special_prep';
const difference = (start: Observation, end: Observation) => start == null || end == null ? null : end - start;
export const signedLedgerValue = (value: Observation) => value == null ? '—' : value > 0 ? `+${value}` : String(value);
const actions = ['', '购买干员', '购买装备', '免费选取', '出售', '装备', '刷新', '免费刷新', '升本', '免费升本', '锁店', '特殊选择'];
function decodeTransaction(tx: Transaction) {
  const code = tx[0];
  const item = tx.length >= 6;
  const kind = !item ? null : code === 2 || code === 5 || (code === 3 && tx[6] === 1) ? 'equip' : 'op';
  const name = item ? tx[4] : undefined;
  const gold = !item || tx[5] === -1 ? null : tx[5] === 1;
  const consumed = code === 5 && tx[6] === 1;
  let label = actions[code];
  if (item) label = `${consumed ? '使用' : label} ${name || '未识别'}${gold ? ' ★' : ''}`;
  if (code === 5 && !consumed) label += ` → ${tx[7] || '未识别'}`;
  if (code === 8 || code === 9) label += ` ${tx[3]}本`;
  if (code === 10) label = tx[1] ? '锁店' : '解除锁店';
  if (code === 11) label += ` ${tx[1]}`;
  if (code === 12) label = tx[1] > 0 ? '休整到账' : '休整变动';
  return { code, label, kind, name, gold, delta: tx.length === 2 ? null : tx[1], balance: tx[2] ?? null,
    id: item ? tx[3] : undefined, level: code === 8 || code === 9 ? tx[3] : undefined,
    consumed, target: code === 5 ? tx[7] : undefined, locked: code === 10 ? tx[1] : undefined,
    option: code === 11 ? tx[1] : undefined };
}

export function isFinalLedgerRound(mode: string, round: number) {
  // 模式上限比已核验的资金表覆盖更广；未知模式不能套用默认的 15 轮。
  const knownMode = /^mode_(training_2|single_(funny|[1-9]|1\d|20)|multi_(funny|normal|hard|abyss))$/.test(mode);
  return knownMode && round >= maxRoundForMode(mode);
}

function baseFunds(mode: string, next: number): Observation {
  switch (mode) {
    case 'mode_single_7': case 'mode_single_9': case 'mode_single_15':
    case 'mode_multi_normal': case 'mode_multi_hard': case 'mode_multi_abyss':
      return Math.min(next + 3, 11);
    case 'mode_single_funny': return Math.min(next + 5, 11);
    case 'mode_training_2': return [3, 9, 10, 10][next - 1] ?? null;
    default: return null;
  }
}

function nextFunds(ledger: RoundLedger, row: PackedRound) {
  const [r, stage, , alive, start, end, , , , receipt, , , econ] = row;
  const next = r + 1;
  const finalRound = isFinalLedgerRound(ledger.mode_id, r);
  const sources: string[] = [];
  const result = (total: Observation, minTotal: Observation) => {
    const value = receipt != null ? `已到账 ${receipt}` : total != null ? String(total)
      : minTotal != null ? `至少 ${minTotal}` : '—';
    return { next: finalRound && receipt == null ? null : next, sources, total, minTotal, receipt,
      value, summary: receipt != null ? value : `合计 ${value}` };
  };
  if (finalRound || stage === 'end' || alive !== 1) return result(null, null);
  const band = ledger.strategist_band_id;
  const modeBase = baseFunds(ledger.mode_id, next);
  const base = modeBase == null || (!band && next <= 3) ? null
    : band === 'band_lmlee' && next <= 3 ? [0, 0, 15][next - 1] : modeBase;
  const verified = base != null && start != null && end != null && !ledger.mid_join
    && !econ.unknown_bonus && (Boolean(band) || end === 0);
  let pendingBonus = false;
  let sum = base ?? 0;
  let minSum = sum;
  const locked = !isPrep(stage);
  const add = (name: string, amount: number, guaranteed = true) => {
    if (!amount) return;
    sources.push(`${name} +${amount}`);
    sum += amount;
    if (guaranteed) minSum += amount;
  };
  // 这里只登记金额非负的未结算加成；缺快照或未知收支由 verified 单独否决。
  const pending = (reason: string) => { pendingBonus = true; sources.push(reason); };
  if (base != null) sources.push(`基础 ${base}`);
  if (band === 'band_cannot' && end != null) {
    add('坎诺特结余', end, locked);
    if (end >= 5) add('利息', 1, locked);
  }
  if (stage !== 'special_prep' && econ.mlynar) add('玛恩纳', econ.mlynar);
  if (band === 'band_mlynar' && stage !== 'special_prep' && econ.mlynar == null) pending('玛恩纳计数未采集');
  add('见钱眼开玩偶', (econ.greed_normal ?? 0) * 2 + (econ.greed_gold ?? 0) * 4);
  add('出售返利', (econ.sold_next_1 ?? 0) + (econ.sold_next_2 ?? 0) * 2);
  for (const b of econ.bounties ?? []) {
    if (b.status === 'confirmed') add('悬赏击破', b.coin);
    else if (b.status === 'escaped') sources.push('悬赏已逃逸');
    else pending(`悬赏 ${b.coin} 待结算`);
  }
  const { vision_start: from, vision_open: to } = econ;
  if (econ.vision_active && from != null && to != null) {
    add('远见', Math.max(0, Math.floor(to / 10) - Math.floor(from / 10)) * 2, locked);
  }
  if (receipt == null) {
    if (econ.vision_combat_crossed) pending('远见战中跨档 · 待结算');
    else if (econ.vision_auto_stacker || (econ.vision_active && (from == null || to == null || (!row[2] && stage !== 'settle')))) {
      pending('远见叠层待结算');
    }
  }
  if (econ.thrifty_normal || econ.thrifty_gold) {
    const dolls = [econ.thrifty_normal && `普通×${econ.thrifty_normal}`, econ.thrifty_gold && `精锐×${econ.thrifty_gold}`];
    pending(`精打细算玩偶已激活（${dolls.filter(Boolean).join('、')}）· 待实测核验`);
  }
  // 老鲤在休整结束时触发，v2 只有在场标记，没有触发数。
  if (econ.lee_normal || econ.lee_gold) pending('干员老鲤 · 休整结束收益待核验');
  return result(verified && !pendingBonus ? sum : null, verified && pendingBonus && receipt == null ? minSum : null);
}

const phases: Record<string, string> = { prep: '休整', special_prep: '特殊休整', self: '交战', assist: '协防',
  boss: '首领战', settle: '结算', end: '结束', pause: '暂停', battle_wait: '等待交战', boss_wait: '等待首领战' };
export function ledgerDetail(ledger: RoundLedger | undefined, number: number) {
  const row = ledger?.rounds.find(([r]) => r === number);
  if (!row || !ledger?.seat) return null;
  const [r, stage, fighting, alive, start, end, spent, upgradeCost, refreshCost, receipt, tx, bonds, econ] = row;
  return {
    r, stage, phase: phases[stage] ?? '未采集', fighting, alive, seat: ledger.seat,
    gapAt: econ.gap_at ?? (ledger.joined?.round === r && ledger.joined.gap ? ledger.joined.prefix : undefined),
    start, end, spent, upgradeCost, refreshCost, receipt, econ, net: difference(start, end),
    balanceLabel: isPrep(stage) ? '当前' : '开战', transactions: tx.map(decodeTransaction),
    bonds: bonds.map(([id, s, o, p, pb, pt]) => ({
      id, name: mapBondIdToCovenant(id) || id, start: s, open: o, delta: difference(s, o),
      peak: p ?? null, permanent: pb ?? null, temporary: pt ?? null,
      parts: p == null ? '未采集' : `永久 ${pb} + 临时 ${pt}`,
    })),
    funds: nextFunds(ledger, row),
  };
}
export type LedgerDetail = NonNullable<ReturnType<typeof ledgerDetail>>;
