import { useState } from 'react';
import { Ban, ChevronDown, ChevronUp, Repeat2 } from 'lucide-react';
import { position, reserveTrigger, traits, type Formation, type Piece, type StrategistId } from './catalog';
import { Avatar, operatorName, type Apply, type OpenDialog } from './controls';
import {
  needsTarget, setStrategyTarget, strategistInfo, strategistPlan, strategists, strategistTargets, strategyTurn, takeCareAmount,
} from './strategists';

export function StrategyPortrait({ id }: { id: StrategistId }) {
  return id ? <img className="fc-avatar" src={strategistInfo(id).image} alt="" decoding="async" /> : <Ban size={20} />;
}

function matchesTrigger(c: Piece, id: StrategistId) {
  return traits(c).some(rule => {
    if (id === 'band_limit') return rule.kind === 'battle' && !rule.p.bond_add_as_tmp;
    if (c.p < 0 && !reserveTrigger(rule)) return false;
    return id === 'band_prepfin' ? rule.event === 'PREP_FIN' : id === 'band_gain' && rule.event === 'GAIN';
  });
}

function Targets({ state, round, apply }: { state: Formation; round?: number; apply: Apply }) {
  const plan = state.strategist;
  const current = round === undefined ? plan.target : plan.perRound[round];
  const pick = (target: string | null | undefined) => apply({ ...state, strategist: setStrategyTarget(plan, target, round) });
  const candidates = [...strategistTargets(state, plan.id)].sort((a, b) =>
    Number(matchesTrigger(b, plan.id)) - Number(matchesTrigger(a, plan.id)));
  return <>
    <div className="fc-inline">
      {round !== undefined && <button aria-pressed={current === undefined} onClick={() => pick(undefined)}>
        <Repeat2 size={15} />沿用默认 · {plan.target ? operatorName(plan.target) : '不使用'}</button>}
      <button aria-pressed={current === null} onClick={() => pick(null)}>
        <Ban size={15} />{round === undefined ? '不使用' : '本回合不用'}</button>
    </div>
    {!candidates.length && <p>{plan.id === 'band_limit' ? '场上暂无干员' : '场上和整备区暂无干员'}</p>}
    <div className="fc-choices">{candidates.map(c =>
      <button key={c.id} aria-pressed={current === c.id} onClick={() => pick(c.id)}>
        <Avatar id={c.id} /><span>{operatorName(c.id)}
          <small>{c.p < 0 ? '整备区' : position(c.p)} · {c.elite ? '精锐' : '普通'}</small>
        </span>
      </button>)}</div>
  </>;
}

function effect(state: Formation) {
  switch (state.strategist.id) {
    case 'band_limit': return `场上目标本场叠层上限 +${state.round}，随回合递增`;
    case 'band_prepfin': return '额外触发一次休整期结束时的特质';
    case 'band_gain': return '触发获得时特质，受投资人加成';
    case 'band_jenga': return '目标已激活的盟约各 +9 层 · R4 解锁 · 冷却 3 回合';
    case 'band_takecare': return `开战每阶随机 1 人，已激活盟约 +${takeCareAmount(state.events.shop)} 层 · 以命中估算`;
    case 'band_emperor': return '再部署时间 -50%，助力部署叠满，不直接加层';
    default: return '仅计算基础叠层';
  }
}

export function StrategistControls({ state, apply, open, close }: {
  state: Formation; apply: Apply; open: OpenDialog; close(): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const plan = state.strategist, info = strategistInfo(plan.id);
  const current = strategyTurn(plan, state.round);
  const choose = () => open('选择策略家', <div className="fc-strategies">
    {strategists.map(item => <button key={item.id} aria-pressed={plan.id === item.id}
      onClick={() => item.id === plan.id ? close() : apply({ ...state, strategist: strategistPlan(item.id) })}>
      <StrategyPortrait id={item.id} />
      <span>{item.name}{item.title && ` · ${item.title}`}<small>{item.effect}</small></span>
    </button>)}
  </div>);
  const chooseTarget = (round?: number) => open(`${info.name} · ${round ? `R${round} 触发目标` : '默认触发目标'}`,
    <Targets state={state} round={round} apply={apply} />);
  return <section className="fc-strategy" aria-label="策略家">
    <div className="fc-bar">
      <h3>策略家</h3>
      <button aria-label="选择策略家" onClick={choose}><StrategyPortrait id={plan.id} />{info.name}<ChevronDown size={14} /></button>
      {needsTarget(plan.id) && <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        逐回合{expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button>}
    </div>
    <small>{effect(state)}</small>
    {needsTarget(plan.id) && <>
      <div className="fc-row">
        <button aria-label="默认触发目标" onClick={() => chooseTarget()}>
          默认{plan.target && <Avatar id={plan.target} />}{plan.target ? operatorName(plan.target) : '不使用'}<ChevronDown size={14} />
        </button>
        <span>R{state.round} · <b>{current.blocked || (current.target ? operatorName(current.target) : '不使用')}</b></span>
      </div>
      {expanded && <div className="fc-turns">{Array.from({ length: 16 - state.round }, (_, i) => {
        const round = state.round + i, { target, blocked } = strategyTurn(plan, state.round, round);
        const custom = Object.hasOwn(plan.perRound, round);
        return <button key={round} disabled={!!blocked} aria-current={i === 0 ? 'step' : undefined}
          onClick={() => chooseTarget(round)}>
          <strong>R{round}</strong>
          <span>{blocked || (target ? operatorName(target) : '不用')}
            {!blocked && <small>{custom ? '单独指定' : '沿用默认'}</small>}</span>
        </button>;
      })}</div>}
    </>}
  </section>;
}
