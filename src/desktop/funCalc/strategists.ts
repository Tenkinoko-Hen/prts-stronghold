import { PACT_STRATEGIES } from '../../data/pactEncyclopedia';
import { strategistIds, type Formation, type StrategistId, type StrategistPlan } from './catalog';

export const needsTarget = (id: StrategistId) =>
  id === 'band_limit' || id === 'band_prepfin' || id === 'band_gain' || id === 'band_jenga';

export const strategists = strategistIds.map(id => {
  if (!id) return { id, name: '无策略家', title: '', image: '', effect: '仅计算基础叠层' };
  const { name, title, image, effect } = PACT_STRATEGIES.find(s => s.id === id)!;
  return { id, name, title, image, effect };
});

export const strategistInfo = (id: StrategistId) => strategists.find(item => item.id === id)!;
export const takeCareAmount = (shop: number) => 1 + Number(shop >= 3) + Number(shop >= 5);
export const strategistPlan = (id: StrategistId = '', target: string | null = null): StrategistPlan =>
  ({ id, target, perRound: {} });

export function strategistTargets({ team, reserve }: Pick<Formation, 'team' | 'reserve'>, id: StrategistId) {
  if (!needsTarget(id)) return [];
  return id === 'band_limit' ? team : team.concat(reserve);
}

export function setStrategyTarget(plan: StrategistPlan, value: string | null | undefined, round?: number): StrategistPlan {
  const perRound = { ...plan.perRound };
  if (round === undefined) {
    const target = value ?? null;
    for (const key of Object.keys(perRound)) {
      if (perRound[+key] !== null && perRound[+key] === target) delete perRound[+key];
    }
    return { ...plan, target, perRound };
  }
  if (value === undefined || (value !== null && value === plan.target)) delete perRound[round];
  else perRound[round] = value;
  return { ...plan, perRound };
}

export function cleanStrategyTargets(state: Formation): StrategistPlan {
  const plan = state.strategist;
  if (!needsTarget(plan.id)) return plan;
  const eligible = new Set(strategistTargets(state, plan.id).map(c => c.id));
  const target = plan.target && eligible.has(plan.target) ? plan.target : null;
  const perRound = Object.fromEntries(Object.entries(plan.perRound)
    .filter(([, id]) => id === null || (id !== target && eligible.has(id))));
  return { id: plan.id, target, perRound };
}

// 推演从当前回合开始；只有实际使用才启动冷却。null 是明确停用，不能用 ?? 回退。
export function strategyTurn({ id, target, perRound }: StrategistPlan, start: number, round = start) {
  const pick = (r: number) => Object.hasOwn(perRound, r) ? perRound[r] : target;
  if (id === 'band_jenga') {
    if (round < 4) return { id, target: null, blocked: 'R4 解锁' };
    let ready = Math.max(start, 4);
    while (ready < round) ready += pick(ready) ? 3 : 1;
    if (ready > round) return { id, target: null, blocked: '冷却中' };
  }
  return { id, target: pick(round), blocked: '' };
}

export function scopeNote(state: Formation) {
  if (state.tool === 'aegir') return '理论叠满 · 吞噬按当前站位与朝向结算';
  const { id, target, blocked } = strategyTurn(state.strategist, state.round);
  if (!id) return '理论叠满 · 不含策略家加成';
  if (id === 'band_emperor') return '大帝 · 缩短再部署时间，助力部署叠层达上限，不直接加层';
  if (id === 'band_takecare') return '华法琳 · 每阶随机 1 人，优先按命中当前盟约估算';
  const name = strategistInfo(id).name;
  return target ? `理论叠满 · 已计入${name}技能` : `理论叠满 · ${name}本回合${blocked || '未使用'}`;
}
