import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight, Ban, Bookmark, ChevronLeft, ChevronRight, CircleHelp, Crosshair, Radio,
  RefreshCw, Search, TriangleAlert, Users, X,
} from 'lucide-react';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { getPrimaryOperatorAvatar } from '../data/prtsAvatars';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { EquipIcon } from './EquipIcon';
import {
  blockedByBonds, buildDispatch, carrierLocation, describeRoute, dispatchEquipment, DISPATCH_ITEMS, FIXED_BONDS, INITIAL_SELECTION,
  LEVELS, manualScenario, minimumBans, PHONE_BOT, readDispatchSnapshot,
  type DispatchContext, type DispatchItem, type DispatchModel, type DispatchRules, type DispatchScenario, type Operator,
} from './dispatchAdvisor';
import type { DispatchRequest } from './hudCommandBridge';
import './dispatchAdvisor.css';

type Props = { context: DispatchContext; request?: DispatchRequest; onConsumed?: (request: DispatchRequest) => void };
type Update = (patch: Partial<DispatchRules>) => void;
type Controls = { model: DispatchModel; update: Update };
const captions = { pager: '至多三选一', phone: '电话 · 随机获得', record: '优先刷新', beacon: '同阶二选一' };
const toggle = (list: string[], name: string) => list.includes(name) ? list.filter(n => n !== name) : [...list, name];

// 缺帧时保留本局意图，但不保留推演结果。新局用新会话，旧跨窗消息不能重新选人。
export function useDispatchMatch({ report, sessionKey }: DispatchContext, request?: DispatchRequest) {
  const key = sessionKey === '' ? '' : report && (sessionKey || report.continuity)
    ? `${sessionKey ?? ''}:${report.continuity ?? ''}` : report?.match;
  const [entry, setEntry] = useState(() => ({
    key, request: !report || request?.matchId == null || request.matchId === report.match ? request : undefined,
  }));
  if (key != null && key !== entry.key) {
    const next = { key, request: undefined };
    setEntry(next);
    return next;
  }
  return entry;
}

export function useDispatch({ context, request }: Props, compact: boolean) {
  const snapshot = useMemo(() => readDispatchSnapshot(context), [context.report, context.raw, context.targets]);
  const [manual, setManual] = useState<DispatchScenario | null>(() => {
    if (compact || context.report) return null;
    const scenario = manualScenario();
    const pick = request && context.catalog.operatorByName.get(request.pick);
    if (pick && pick.tier > scenario.level) scenario.level = pick.tier;
    return scenario;
  });
  const [rules, setRules] = useState<DispatchRules>(() => ({
    ...INITIAL_SELECTION, forward: compact, ...request, exclude: false, coreFirst: false,
  }));
  const scenario = manual ?? snapshot;
  const model = useMemo(() => buildDispatch(context.catalog, scenario, rules, !manual),
    [context.catalog, scenario, rules, manual]);
  const update: Update = patch => setRules(prev => ({ ...prev, ...patch }));
  const { pick, source, special } = model;
  if (!model.error && (pick !== rules.pick || source !== rules.source || special !== rules.special)) {
    update({ pick, source, special });
  }
  const edit = (patch: Partial<DispatchScenario>) => setManual({ ...scenario, ...patch });
  return { model, update, snapshot, edit, setManual };
}

export function ItemBar({ model, update, compact }: Controls & { compact?: boolean }) {
  return <div className="da-items">
    {(Object.keys(DISPATCH_ITEMS) as DispatchItem[]).map(item => {
      const name = DISPATCH_ITEMS[item];
      const equip = dispatchEquipment(model.catalog, item);
      return <button key={item} aria-label={name} aria-pressed={model.rules.item === item}
        title={equip?.normalDesc} onClick={() => update({ item, special: false, elite: false, allTiers: false })}>
        <EquipIcon name={name} trapId={equip?.trapId} size={compact ? 22 : 34} />
        <span>{name}{!compact && <small>{captions[item]}</small>}</span>
      </button>;
    })}
  </div>;
}

export function Direction({ model, update }: Controls) {
  const [previousTarget, setPreviousTarget] = useState('');
  const canReturn = model.route?.choices.some(o => o.name === previousTarget);
  if (previousTarget && !model.error && !canReturn) setPreviousTarget('');
  return <div className="da-group">
    {[false, true].map(forward => <button key={String(forward)} aria-pressed={model.rules.forward === forward}
      onClick={() => {
        if (forward === model.rules.forward) return;
        const source = model.route?.source.name ?? '';
        setPreviousTarget(forward ? model.target?.name ?? '' : '');
        update({ forward, special: false, pick: forward ? source : previousTarget, source: forward ? '' : source });
      }}>
      {forward ? <Radio /> : <Crosshair />}{forward ? '给谁用' : '想找谁'}
    </button>)}
  </div>;
}

export function PhoneOptions({ model: { rules }, update }: Controls) {
  if (rules.item !== 'phone') return null;
  return <div className="da-row da-phone">
    <div className="da-group">
      <button aria-pressed={!rules.elite} onClick={() => update({ elite: false })}>普通 · 1 名</button>
      <button aria-pressed={rules.elite} onClick={() => update({ elite: true })}>精锐 · 2 名</button>
    </div>
    <div className="da-group">
      <button aria-pressed={!rules.allTiers} onClick={() => update({ allTiers: false })}>当前本数</button>
      <button aria-pressed={rules.allTiers} onClick={() => update({ allTiers: true })}>全阶 (1–6 本)</button>
    </div>
  </div>;
}

function Portrait({ op, sub, selected, label, choose }: {
  op: Operator; sub: string; selected: boolean; label: string; choose: () => void;
}) {
  const avatar = getPrimaryOperatorAvatar(op.name);
  return <button className="da-portrait" aria-pressed={selected} aria-label={label}
    title={`${op.name} · ${op.tier} 阶 · ${op.covenants.join(' / ')}`} onClick={choose}>
    {avatar && <img src={avatar} loading="lazy" decoding="async" alt="" />}
    <span><b>{op.name}</b><small>{sub}</small></span>
  </button>;
}

export function RosterEmpty({ model, term, filter, forward, changeLevel }: {
  model: DispatchModel; term: string; filter: string; forward: boolean; changeLevel?: (level: number) => void;
}) {
  const { scenario, units, excluded, pool, targets, live } = model;
  const op = term && units.find(o => o.searchKeys.split('\n', 1)[0].split(/\s+/).includes(term));
  if (op && (excluded.has(op.name) || blockedByBonds(op, scenario.bans, model.catalog))) {
    return <div className="da-empty">{op.name}已因禁选离池</div>;
  }
  if (op && (!live || !forward) && pool.includes(op) && !targets.includes(op) && op.tier > scenario.level) {
    return <div className="da-empty">
      <span>{op.name}为 {op.tier} 阶，超出当前 {scenario.level} 本</span>
      {!live && changeLevel && <button onClick={() => changeLevel(op.tier)}>升至 {op.tier} 本</button>}
    </div>;
  }
  return <div className="da-empty">{!term && filter === '追卡' ? '当前范围没有追卡目标'
    : !term && (filter === '持有' || forward) ? '暂无可用干员' : '没有匹配的干员'}</div>;
}

export function Roster({ model, select, editing = false, compact = false, changeLevel }: {
  model: DispatchModel; select: (op: Operator) => void; editing?: boolean; compact?: boolean; changeLevel?: (level: number) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('全部');
  const { wanted, owned, rules, target, route } = model;
  const forward = !editing && rules.forward;
  const rows = editing ? model.usable : forward ? model.carriers.map(r => r.op) : model.targets;
  const term = query.trim().toLowerCase();
  const matches = rows.filter(o => (filter === '全部' || (filter === '追卡' ? wanted.has(o.name) : owned.has(o)))
    && (o.searchKeys.toLowerCase().includes(term) || (o.charId === PHONE_BOT && '森蚺'.includes(term))))
    .sort((a, b) => Number(wanted.has(b.name)) - Number(wanted.has(a.name)));
  return <div className="da-roster">
    <div className="da-row">
      <label className="da-search"><Search />
        <input type="search" aria-label="搜索干员" placeholder="干员、拼音、别名或盟约" value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length === 1) select(matches[0]);
          }} />
      </label>
      <div className="da-group">{(compact ? ['全部', '追卡'] : ['全部', '追卡', '持有']).map(label =>
        <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}>
          {label === '追卡' && <Bookmark />}{label}
        </button>)}</div>
    </div>
    <div className="da-grid da-list" key={`${term}/${filter}`}>
      {matches.map(op => <Portrait key={op.charId} op={op} label={editing ? op.name : forward ? `给${op.name}用` : `找${op.name}`}
        sub={`${op.tier} 阶${op.charId === PHONE_BOT ? ' · 森蚺' : wanted.has(op.name) ? ' · 追卡' : owned.has(op) ? ' · 持有' : ''}`}
        selected={editing ? owned.has(op) : op === (forward ? route?.source : target)} choose={() => select(op)} />)}
      {!matches.length && <RosterEmpty model={model} term={term} filter={filter} forward={forward} changeLevel={changeLevel} />}
    </div>
  </div>;
}

function Page({ label, rows, selected, children }: {
  label: string; rows: Operator[]; selected: Operator | undefined; children: (op: Operator, i: number) => React.ReactNode;
}) {
  const [page, setPage] = useState(() => selected ? Math.floor(rows.indexOf(selected) / 5) : 0);
  const pages = Math.ceil(rows.length / 5);
  const index = Math.min(page, pages - 1);
  return <section className="da-page">
    <div className="da-row"><strong>{label}</strong><em>{rows.length} 名</em>
      {pages > 1 && <div className="da-pagination">
        <button title="上一页" aria-label={`${label}上一页`} disabled={!index} onClick={() => setPage(index - 1)}><ChevronLeft /></button>
        {index + 1} / {pages}
        <button title="下一页" aria-label={`${label}下一页`} disabled={index === pages - 1} onClick={() => setPage(index + 1)}><ChevronRight /></button>
      </div>}
    </div>
    <div className="da-grid">{rows.slice(index * 5, index * 5 + 5).map((op, i) => children(op, index * 5 + i))}</div>
  </section>;
}

export function Results({ model, update, compact }: Controls & { compact?: boolean }) {
  const { rules, route, routes, scenario, target, forecast, live } = model;
  const { item, forward } = rules;
  if (!route) return <div className="da-empty">
    {live && !model.carriers.length ? '本人场上和备战区暂无可用干员'
      : !forward && target ? '当前可用干员无法覆盖该目标'
      : forward ? '请选择使用对象' : '请选择目标干员'}
  </div>;
  const { source, key, choices } = route;
  const { title, note } = describeRoute(route, rules, scenario.level, forecast[scenario.level]);
  const routeKey = `${item}/${forward}/${target?.charId}/${scenario.level}/${rules.allTiers}`;
  return <>
    {(compact || !forward) && <Page label={forward ? '可用干员' : '可以给谁用'} key={routeKey}
      rows={routes.map(r => r.op)} selected={source}>
      {(op, i) => <Portrait key={op.charId} op={op} label={`给${op.name}用`} selected={op === source}
        sub={carrierLocation(routes[i])} choose={() => update(forward
          ? { pick: op.name, special: op.charId === PHONE_BOT } : { source: op.name })} />}
    </Page>}
    <div className="da-row da-route">
      <strong>给{source.name}用</strong><ArrowRight />
      {item !== 'beacon' && <CovenantEmblemSvg name={key} size={16} />}<b>{key}</b>
      {target && <><ArrowRight /><strong>找{target.name}</strong></>}
      <em>{choices.length ? title : '暂无候选'}</em>
    </div>
    {!!choices.length && <Page label="参考干员" key={`${routeKey}/${source.charId}/${choices.map(o => o.charId).join()}`}
      rows={choices} selected={target}>
      {op => <Portrait key={op.charId} op={op} label={`反查${op.name}`} selected={op === target}
        sub={`${op.tier} 阶${op === target ? ' · 目标' : op === source ? ' · 自身' : ''}`}
        choose={() => update({ forward: false, pick: op.name, source: source.name, special: false })} />}
    </Page>}
    <div className="da-note"><TriangleAlert /><span>{!route.owned && `需先持有${source.name}。`}{note}
      {item !== 'beacon' && ['老鲤', '纯烬艾雅法拉'].includes(source.name) && ' 第一盟约顺序待实局确认。'}
    </span></div>
  </>;
}

export function BanDetails({ model }: { model: DispatchModel }) {
  return <div className="da-details">
    <p>禁选盟约：{model.scenario.bans.join('、') || '无'}</p>
    <p>禁选干员：{[...model.excluded].join('、') || '无'}</p>
  </div>;
}

function BanEditor({ model, save }: { model: DispatchModel; save: (bans: string[]) => void }) {
  const [draft, set] = useState(model.scenario.bans);
  return <>
    {[model.catalog.coreCovenants, model.catalog.subCovenants].map((group, i) => {
      const count = group.filter(b => draft.includes(b)).length;
      return <section key={i}><strong>{i ? '附加' : '核心'}盟约 · {count} / 5</strong>
        <div className="da-bonds">{group.map(b =>
          <button key={b} aria-pressed={draft.includes(b)} disabled={FIXED_BONDS.includes(b) || (count >= 5 && !draft.includes(b))}
            onClick={() => set(toggle(draft, b))}><CovenantEmblemSvg name={b} size={16} />{b}</button>)}</div>
      </section>;
    })}
    <div className="da-row">
      <button onClick={() => set([])}>清空</button>
      <button className="da-primary" onClick={() => save(draft)}>确认禁选 · {draft.length}</button>
    </div>
  </>;
}

function Plans({ model, apply }: { model: DispatchModel; apply: (source: string, bans: string[]) => void }) {
  const plans = minimumBans(model);
  return plans.length ? plans.map(p => <section className="da-plan" key={[p.source.charId, ...p.extra].join()}>
    <div className="da-row"><strong>{p.source.name}</strong><ArrowRight />{p.key}
      <em>{p.extra.length ? `追加禁选：${p.extra.join('、')}` : '无需追加禁选'}</em></div>
    <p>候选：{p.choices.map(o => o.name).join('、')}</p>
    <button onClick={() => apply(p.source.name, [...model.scenario.bans, ...p.extra])}>应用到手动推演</button>
  </section>) : <p>当前条件下无法将候选压到 3 人以内。</p>;
}

function MainSession({ context, request }: Props) {
  const { model, update, snapshot, edit, setManual } = useDispatch({ context, request }, false);
  const { rules, scenario, live, route, target, forecast, owned, equip, error } = model;
  const [dialog, setDialog] = useState<'' | '推演规则' | '禁选盟约' | '编辑持有' | '最少禁选推演'>('');
  const close = () => setDialog('');
  useEscapeLayer(!!dialog, ESCAPE_PRIORITY.MODAL, close);
  const changeLevel = (level: number) => {
    edit({ level });
    if (target && route) update({ source: route.op.name });
  };
  return <div className="da da-main">
    <ItemBar model={model} update={update} />
    <div className="da-row da-toolbar">
      <Direction model={model} update={update} />
      {!error && <>
        {rules.item !== 'beacon' && <div className="da-group da-levels">
          {LEVELS.map(n => <button key={n} aria-label={`${n} 本`} aria-pressed={n === scenario.level}
            onClick={() => changeLevel(n)}>{n} 本</button>)}
        </div>}
        <button onClick={() => setDialog('禁选盟约')}><Ban />禁选 {scenario.bans.length + model.excluded.size}</button>
        <button onClick={() => setDialog('编辑持有')}><Users />持有 {owned.size}</button>
      </>}
      <div className="da-row da-end">
        <span>{live ? '跟随本局' : '手动推演'}</span>
        {live && <button onClick={() => setManual(error ? manualScenario() : snapshot)}>转手动</button>}
        {context.report && <button disabled={live} onClick={() => setManual(null)}><RefreshCw />读取本局</button>}
        <button aria-label="推演规则" title="推演规则" onClick={() => setDialog('推演规则')}><CircleHelp /></button>
      </div>
    </div>
    {error ? <div className="da-empty">{error}</div> : <div className="da-workspace">
      <aside>
        <strong>{rules.forward ? '选择使用对象' : '选择目标'} · {live ? '本局' : context.catalog.seasonLabel}</strong>
        <Roster key={String(rules.forward)} model={model} changeLevel={changeLevel} select={op => update({
          pick: op.name, source: '', special: op.charId === PHONE_BOT,
        })} />
      </aside>
      <article>
        <PhoneOptions model={model} update={update} />
        {rules.item === 'pager' && <div className="da-row">
          <div className="da-group">
            <button aria-pressed={!rules.exclude} onClick={() => update({ exclude: false })}>自身占位</button>
            <button aria-pressed={rules.exclude} onClick={() => update({ exclude: true })}>自身不占位</button>
          </div>
          <div className="da-group">
            <button aria-pressed={!rules.coreFirst} onClick={() => update({ coreFirst: false })}>图鉴原序</button>
            <button aria-pressed={rules.coreFirst} onClick={() => update({ coreFirst: true })}>核心优先</button>
          </div>
        </div>}
        {target && <div className="da-row"><Crosshair /><strong>目标 · {target.name}</strong>
          {!live && <button aria-pressed={model.wanted.has(target.name)} onClick={() => edit({
            wanted: toggle([...model.wanted], target.name),
          })}><Bookmark />{model.wanted.has(target.name) ? '追卡中' : '加入追卡'}</button>}
        </div>}
        <Results model={model} update={update} />
        {!!forecast.length && <section>
          <div className="da-row"><strong>升本影响 · 候选人数</strong>
            {target && <button className="da-primary da-end" onClick={() => setDialog('最少禁选推演')}>最少禁选推演</button>}
          </div>
          <div className="da-forecast">{forecast.map((count, i) =>
            <button key={i} aria-pressed={i + 1 === scenario.level} onClick={() => changeLevel(i + 1)}>
              {i + 1} 本<b>{count ?? '—'}</b>
            </button>)}</div>
        </section>}
        {equip && <section className="da-description"><strong>图鉴原文 · {equip.name}</strong>
          <p>{rules.item === 'phone' && rules.elite ? equip.eliteDesc : equip.normalDesc}</p>
        </section>}
        {(scenario.bans.length > 0 || model.excluded.size > 0) && <BanDetails model={model} />}
      </article>
    </div>}
    {dialog && <div className="da-backdrop" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label={dialog} className="da-dialog" onClick={e => e.stopPropagation()}>
        <div className="da-row"><strong>{dialog}</strong>
          <button className="da-end" title="关闭" aria-label="关闭" onClick={close}><X /></button>
        </div>
        {dialog === '推演规则' ? <>
          <p>候选来自当前序列的常规棋池，多核心干员仅在全部核心被禁时离池。无核心时，全部盟约被禁才离池。</p>
          <p>寻呼至多三选一。自身是否占位、仅剩同名时能否返回自身、电话等级限制、外援、特殊单位与装备槽限制、随机权重均待实局确认。</p>
          <p>老鲤、纯烬艾雅法拉的第一盟约顺序待实局确认。信标会销毁原干员。</p>
        </> : error ? <p>{error}</p> : <>
          {live && <p>调整仅应用到手动推演，本局数据不变。</p>}
          {dialog === '禁选盟约' && <>
            <BanDetails model={model} />
            <BanEditor model={model} save={bans => { edit({ bans }); close(); }} />
          </>}
          {dialog === '编辑持有' && <Roster model={model} editing select={op => edit({
            held: owned.has(op) ? scenario.held.filter(p => p.charId !== op.charId && p.name !== op.name)
              : [...scenario.held, { charId: op.charId, name: op.name, location: 'manual' }],
          })} />}
          {dialog === '最少禁选推演' && <Plans model={model} apply={(source, bans) => {
            edit({ bans }); update({ source }); close();
          }} />}
        </>}
      </div>
    </div>}
  </div>;
}

export default function DispatchAdvisorView({ context, request, onConsumed }: Props) {
  const entry = useDispatchMatch(context, request);
  useEffect(() => {
    if (request) onConsumed?.(request);
  }, [onConsumed, request]);
  return <MainSession key={entry.key} context={context} request={entry.request} />;
}
