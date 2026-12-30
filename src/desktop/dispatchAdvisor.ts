import { PACT_OPERATORS, PACT_WEAPONS } from '../data/pactEncyclopedia';
import { CURRENT_SEQUENCE_ID, resolveCompSequence, type SeasonCatalog, type SeasonOperatorEntry } from '../data/seasonCatalog';
import { reportBanFields } from './banSyncEvidence';
import { formatDiyPlaceholder, type BattleReport } from './battleReportData';
import { isSoloMode } from './combatTelemetry';
import { normalizeOperatorName } from './covenantBonds';
import type { ShopTargetEntry } from './shopTargetStore';

export const DISPATCH_ITEMS = { pager: '寻呼模块', phone: '简易通讯机', record: '人事部记录', beacon: '信标' } as const;
export type DispatchItem = keyof typeof DISPATCH_ITEMS;
export type Operator = SeasonOperatorEntry;
export const PHONE_BOT = 'char_618_acrbot';
export const FIXED_BONDS = ['投资人', '调和', '协防干员', '独行', '绝技'];
export const LEVELS = [1, 2, 3, 4, 5, 6];
const hidden = new Set(PACT_OPERATORS.filter(o => o.isHidden).map(o => o.charId));

export interface DispatchSelection {
  item: DispatchItem;
  forward: boolean;
  pick: string;
  source: string;
  elite: boolean;
  allTiers: boolean;
  special: boolean;
}
export const INITIAL_SELECTION: DispatchSelection = {
  item: 'pager', forward: true, pick: '', source: '', elite: false, allTiers: false, special: false,
};
export interface DispatchRules extends DispatchSelection {
  exclude: boolean;
  coreFirst: boolean;
}

export interface DispatchContext {
  catalog: SeasonCatalog;
  sessionKey?: string;
  report: BattleReport | null;
  raw: unknown;
  targets: readonly ShopTargetEntry[];
}

export interface DispatchScenario {
  level: number;
  bans: string[];
  excluded: string[];
  held: { charId: string; name: string; location: 'deployed' | 'bench' | 'manual'; diy?: boolean }[];
  wanted: string[];
  error: string;
}

export function manualScenario(): DispatchScenario {
  return { level: 4, bans: [], excluded: [], held: [], wanted: [], error: '' };
}

// 只读当前帧；战报历史补齐、攻略回合和队友本数都不能证明本席本回合持有。
export function readDispatchSnapshot({ report, raw, targets }: DispatchContext): DispatchScenario {
  const self = report?.self ?? (isSoloMode(report?.mode) ? 1 : null);
  const seat = self !== null ? report?.lineups[self] : undefined;
  const level = seat ? Math.max(seat.shopLevel ?? 0, report?.shopLevels?.[seat.seat] ?? 0) : 0;
  const currentPieces = seat && (seat.piecesRound !== undefined
    ? seat.piecesRound === report?.current
    : seat.round === report?.current && !(seat.deployed.length === 0 && seat.bench.length === 0 && seat.deployedCount > 0));
  if (!report?.current || !currentPieces || !LEVELS.includes(level)) {
    return { ...manualScenario(), level: 0, error: '本人本回合阵容未同步，暂停道具建议' };
  }
  if (!reportBanFields(raw, report).confirmed) {
    return { ...manualScenario(), level, error: '等待确认本局禁选' };
  }
  const excluded = [...report.bannedOperators, ...report.bannedCharIds];
  for (const slot of seat.squad) {
    if (slot.isBanned) excluded.push(slot.charId, slot.name);
  }
  const held: DispatchScenario['held'] = [];
  const seen = new Set<number>();
  for (const location of ['deployed', 'bench'] as const) {
    for (const piece of seat[location]) {
      if (piece.instId > 0 && seen.has(piece.instId)) continue;
      if (piece.instId > 0) seen.add(piece.instId);
      held.push({ charId: piece.charId, name: piece.name, location, diy: !!formatDiyPlaceholder(piece.chessId) });
    }
  }
  return {
    level, held, excluded: excluded.filter(Boolean), bans: report.bannedCovenants, error: '',
    wanted: targets.filter(t => t.kind === 'operator' && t.mode !== 'hold').flatMap(t => [t.id, t.name]),
  };
}

export function dispatchEquipment(catalog: SeasonCatalog, item: DispatchItem) {
  const base = PACT_WEAPONS.find(w => w.name === DISPATCH_ITEMS[item])!;
  const equip = catalog.equips.find(w => w.id === base.id);
  return equip?.name === base.name && equip.normalDesc === base.normalDesc && equip.eliteDesc === base.eliteDesc
    ? equip : null;
}

function removalBonds(op: Operator, catalog: SeasonCatalog) {
  const core = op.covenants.filter(b => catalog.coreCovenants.includes(b));
  return core.length ? core : op.covenants;
}

export function blockedByBonds(op: Operator, bans: string[], catalog: SeasonCatalog) {
  return removalBonds(op, catalog).every(b => bans.includes(b));
}

export interface Carrier {
  op: Operator;
  deployed: number;
  bench: number;
  owned: boolean;
}

export function carrierLocation(row: Carrier) {
  const count = row.deployed + row.bench;
  if (!count) return row.owned ? '已持有' : '需先持有';
  const place = row.deployed && row.bench ? '场上+备战' : row.deployed ? '场上' : '备战';
  return count > 1 ? `${place} ×${count}` : place;
}

function inRange(op: Operator, level: number, rules: DispatchRules) {
  return rules.item === 'beacon' || (rules.item === 'phone' && rules.allTiers) || op.tier <= level;
}

export function dispatchRoute(source: Operator, pool: Operator[], level: number, rules: DispatchRules, catalog: SeasonCatalog) {
  const beacon = rules.item === 'beacon';
  const bond = rules.item === 'pager' && rules.coreFirst ? removalBonds(source, catalog)[0] : source.covenants[0];
  const group = pool.filter(o => beacon ? o.tier === source.tier : o.covenants.includes(bond) && inRange(o, level, rules));
  const choices = rules.item === 'pager' && rules.exclude && group.some(o => o !== source)
    ? group.filter(o => o !== source) : group;
  return { source, key: beacon ? `${source.tier} 阶` : bond, choices };
}
export type DispatchRoute = ReturnType<typeof dispatchRoute>;

export function describeRoute(route: DispatchRoute, rules: DispatchRules, level: number, next?: number | null) {
  const { source, choices } = route;
  switch (rules.item) {
    case 'beacon':
      return { title: '同阶二选一', note: `消耗${source.name}，原干员会被销毁。自编干员与外援不可用。` };
    case 'record':
      return { title: '优先刷新 1 次', note: '特殊刷新时优先出现第一盟约干员，不保证刷出指定目标，购买仍需花费。' };
    case 'phone':
      return { title: `随机获得 ${rules.elite ? 2 : 1} 名`,
        note: `等级限制待实局确认，按${rules.allTiers ? '全阶' : '当前本数'}参考。${source.charId === PHONE_BOT ? '特殊单位同名返回待确认。' : ''}` };
    case 'pager': {
      const warn = choices.length > 0 && choices.length <= 3 && next != null && next > 3;
      const same = (!rules.forward && rules.pick === source.name) || (choices.length === 1 && choices[0] === source);
      const note = same ? '同名返回机制待实局确认。'
        : warn ? `可考虑先用再升本。升至 ${level + 1} 本，候选 ${choices.length} → ${next} 名。`
        : `至多三选一，${rules.exclude ? '自身不占位' : '自身占位'}按假设推演。`;
      return { title: choices.length > 3 ? '超过 3 名，不保证出现' : '至多三选一', note };
    }
  }
}

export function buildDispatch(catalog: SeasonCatalog, scenario: DispatchScenario, rules: DispatchRules, live: boolean) {
  const { bans, held, level } = scenario;
  const { item, forward } = rules;
  const validBonds = new Set([...catalog.coreCovenants, ...catalog.subCovenants]);
  const units = catalog.operators.filter(o => !o.retired && (!hidden.has(o.charId) || o.charId === PHONE_BOT));
  const equip = dispatchEquipment(catalog, item);
  const error = resolveCompSequence(catalog.seasonId) !== CURRENT_SEQUENCE_ID ? '当前序列与道具图鉴不一致，暂停推演'
    : !equip ? `${DISPATCH_ITEMS[item]}的图鉴效果已变化，暂停推演`
    : !units.length || units.some(o => !o.charId || !LEVELS.includes(o.tier) || !o.covenants.length || o.covenants.some(b => !validBonds.has(b)))
      ? '当前赛季干员或盟约资料不完整，暂停推演'
      : scenario.error || (bans.some(b => !validBonds.has(b)) ? '禁选盟约已变化，请重新核对禁选' : '');
  const byId = new Map(units.map(o => [o.charId, o]));
  const byName = new Map(units.map(o => [normalizeOperatorName(o.name), o]));
  const resolve = (key: string) => byId.get(key) ?? byName.get(normalizeOperatorName(key));
  const excluded = new Set(scenario.excluded.map(k => resolve(k)?.name ?? k));
  const wanted = new Set(scenario.wanted.map(k => resolve(k)?.name).filter(name => name !== undefined));
  const allowed = error ? [] : units.filter(o => !excluded.has(o.name) && !blockedByBonds(o, bans, catalog));
  const pool = allowed.filter(o => !o.isAssist && o.charId !== PHONE_BOT);
  const targets = pool.filter(o => inRange(o, level, rules));
  const usable = allowed.filter(o => o.charId === PHONE_BOT ? item === 'phone' : item !== 'beacon' || !o.isAssist);
  const owned = new Map<Operator, Carrier>();
  for (const piece of held) {
    if (item === 'beacon' && piece.diy) continue;
    const op = piece.charId ? byId.get(piece.charId) : resolve(piece.name);
    if (!op || !usable.includes(op)) continue;
    const row = owned.get(op) ?? { op, deployed: 0, bench: 0, owned: true };
    if (piece.location !== 'manual') row[piece.location]++;
    owned.set(op, row);
  }
  const carriers: Carrier[] = live ? [...owned.values()] : usable
    .filter(o => owned.has(o) || o.charId === PHONE_BOT || (!o.isAssist && inRange(o, level, rules)))
    .map(op => owned.get(op) ?? { op, deployed: 0, bench: 0, owned: false });
  const target = !forward ? targets.find(o => o.name === rules.pick) : undefined;
  const routes = (forward || target ? carriers : []).map(row => ({
    ...row, ...dispatchRoute(row.op, pool, level, rules, catalog),
  })).filter(r => forward || (target && r.choices.includes(target) && (live || r.op !== target)));
  if (target) {
    routes.sort((a, b) => Number(a.op === target) - Number(b.op === target) || Number(b.owned) - Number(a.owned)
      || a.choices.length - b.choices.length || a.op.tier - b.op.tier);
  }
  const requested = forward ? rules.pick : rules.source;
  const selected = routes.find(r => rules.special && item === 'phone' && forward ? r.op.charId === PHONE_BOT : r.op.name === requested);
  const route = selected ?? (live || !forward ? routes[0] : undefined);
  const pick = forward ? selected?.op.name ?? '' : target?.name ?? '';
  const source = forward ? '' : selected?.op.name ?? '';
  const special = forward && selected?.op.charId === PHONE_BOT;
  const forecast = route && item === 'pager' ? LEVELS.map(n => {
    if (!route.owned && route.op.tier > n) return null;
    const { choices } = dispatchRoute(route.op, pool, n, rules, catalog);
    return target && !choices.includes(target) ? null : choices.length;
  }) : [];
  return { error, equip, units, pool, targets, usable, owned, carriers, excluded, wanted, target, routes, route, forecast,
    pick, source, special, catalog, scenario, rules, live };
}

export type DispatchModel = ReturnType<typeof buildDispatch>;

export function minimumBans({ catalog, rules, routes, pool, target, scenario }: DispatchModel) {
  const plans = new Map<string, DispatchRoute & { extra: string[] }>();
  if (!target || rules.item !== 'pager') return [];
  const { bans, level } = scenario;
  for (const route of routes) {
    const { source, choices } = route;
    if (source === target) continue;
    // 保住目标和使用者，只枚举还可留下的至多两人，其余人必须满足完整离池条件。
    const others = choices.filter(o => o !== target && o !== source);
    const keep = Math.min(others.length, choices.includes(source) ? 1 : 2);
    const consider = (saved: Operator[], start: number) => {
      if (saved.length < keep) {
        for (let i = start; i < others.length; i++) consider([...saved, others[i]], i + 1);
        return;
      }
      const needed = others.filter(o => !saved.includes(o)).flatMap(o => removalBonds(o, catalog));
      const extra = [...new Set(needed)].filter(b => !bans.includes(b)).sort();
      const all = [...bans, ...extra];
      if (extra.some(b => FIXED_BONDS.includes(b)) ||
          [catalog.coreCovenants, catalog.subCovenants].some(group => group.filter(b => all.includes(b)).length > 5) ||
          blockedByBonds(target, all, catalog) || blockedByBonds(source, all, catalog)) return;
      const id = [source.charId, ...extra].join('|');
      if (plans.has(id)) return;
      const remaining = pool.filter(o => !blockedByBonds(o, all, catalog));
      plans.set(id, { ...dispatchRoute(source, remaining, level, rules, catalog), extra });
    };
    consider([], 0);
  }
  const result = [...plans.values()].sort((a, b) => a.extra.length - b.extra.length);
  return result.filter(plan => plan.extra.length === result[0].extra.length);
}
