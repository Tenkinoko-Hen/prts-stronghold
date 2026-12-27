import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, ArrowRight, Copy, Download, Heart, PenTool, Star } from 'lucide-react';
import '../css/storyboard.css';
import '../css/board25d.css';
import type { CompPhase, MetaCompGuide } from '../../data/strongholdData';
import { resolveCompSequence, type SeasonCatalog } from '../../data/seasonCatalog';
import { evaluateCompUnderBans, getRecommendedPaceForRound, normalizeBanOperatorName } from '../../utils/tacticalLogic';
import { equipmentNames, isCorrection, ROUND_PACE_HINT, type GuideOperator } from '../../mobile/guideContent';
import { fieldEquipNames, GENERIC_LOADOUT_FALLBACK, loadoutSummary } from '../../components/guidePresentation';
import { DerivedText } from '../../components/DerivedText';
import { OperatorDetails } from '../../components/OperatorDetails';
import { StrategyBadge } from '../../components/StrategyBadge';
import { CompCommentsPanel } from '../../components/CompCommentsPanel';
import { EquipIcon } from '../../desktop/EquipIcon';
import { buildInfographicFilename, downloadPngBlob, renderLineupInfographic, type RenderedInfographicResult } from '../../desktop/lineupInfographic';
import { useResolvedLineupImage } from '../../desktop/lineupImageStore';
import { metaCompGuideToWorkshopLineup } from '../../desktop/lineupWorkshopModel';
import { getConfiguredWorkshopMaps, WorkshopMapPreview } from '../../desktop/WorkshopMapPreview';
import { extractCompFeaturedEquips } from '../../plaza/WebCompCard';
import { ESCAPE_PRIORITY, hasBlockingEscapeLayer, useEscapeLayer } from '../../shared/escapeStack';
import { advanceMediaElementFallback } from '../../shared/prtsEndpoints';
import { kv, kvSet, leadOf } from '../cast';
import { byline, pactTag } from '../comp';
import { buildRoundTimelineRows, deduplicateEquipmentTips, normalizeOpKey, stripMarkdownBold } from '../guideText';
import { DesktopDialog } from '../ui/Dialog';
import { Emblem } from '../ui/Emblem';
import { Face } from '../ui/OperatorAvatar';
import { Peg } from '../ui/bits';
import type { PlazaStore } from '../usePlaza';

const EQUIP_RE = new RegExp(`(${equipmentNames.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
const Marked = ({ text }: { text: string }) => <>{text.split(EQUIP_RE).map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
const phaseLabel = (name: string) => name.replace(/^\d+\s*[·.、]\s*/, '');
/** 阶段名只是「3-8回合」这类时，不再重复显示 */
const sameText = (a: string, b: string) => a.replace(/\s|第|R/gi, '') === b.replace(/\s|第|R/gi, '');
/** 十五回合走完一天：清晨开局，入夜收尾。 */
const timeOf = (round: number) => (round <= 3 ? 'dawn' : round <= 8 ? 'noon' : round <= 11 ? 'dusk' : 'night');

/** 竖排片名：在「·」「：」处换行，字号随最长一行收缩。 */
function Title({ text }: { text: string }) {
  const lines = text.split(/\s*[·：:|｜]\s*/).filter(Boolean);
  const longest = Math.max(...lines.map(l => [...l].length));
  return <h1 data-view-heading tabIndex={-1} aria-label={text} style={{ '--len': Math.max(longest, 6), '--lines': lines.length } as CSSProperties}>{lines.map((l, i) => <span key={i} aria-hidden="true">{l}</span>)}</h1>;
}

function Scene({ comp, phase, prev, isNow, coreKeys, isBanned, onOp }: {
  comp: MetaCompGuide; phase: CompPhase; prev?: CompPhase; isNow: boolean; coreKeys: ReadonlySet<string>;
  isBanned(name: string): boolean; onOp(op: GuideOperator): void;
}) {
  const before = prev && new Set(prev.fieldOperators.map(o => normalizeOpKey(o.name)));
  const tips = new Set(comp.equipmentTips);
  return (
    <article className="sc" data-now={isNow || undefined}>
      <header><h3>{phaseLabel(phase.phaseName)}</h3><p>{!sameText(phaseLabel(phase.phaseName), phase.rounds) && <span>{phase.rounds}</span>}<span>{phase.shopTier}</span></p><p className="sc-goal">{phase.covenantTarget}</p></header>
      <ul className="sc-cast">
        {phase.fieldOperators.map((op, i) => {
          const key = normalizeOpKey(op.name);
          const core = coreKeys.has(key) || op.role?.trim() === '核心';
          const role = op.role?.trim();
          const equips = fieldEquipNames(op, phase.phaseName, tips);
          const note = (op.note?.split('\n').filter(l => l !== equips.join('、')).join(' ') ?? '')
            // 数据里常把「2技能」写两遍，只留一遍；装备名保留
            .replace(/^(\d技能)(?: · (\S+))? (?=\1)/, (_, __, eq) => (eq ? `${eq}。` : ''));
          return (
            <li key={`${op.name}-${i}`}>
              <button type="button" className="unit" data-banned={isBanned(op.name) || undefined} onClick={() => onOp(op)}>
                <Face name={op.name} tier={op.tier} size="lg" />
                <span className="unit-text">
                  <b>{op.name}</b>
                  <small>{isBanned(op.name) ? <i className="is-red">本局已禁</i> : <>{core && <i className="is-red">核心</i>}{before && !before.has(key) && <i className="is-new">新上场</i>}{role && role !== '核心' && role !== '上阵' && role}</>}</small>
                  {equips.length > 0 && <span className="unit-eq">{equips.map((e, k) => <EquipIcon key={k} name={e} size={26} />)}</span>}
                  {note && <span className="unit-note">{stripMarkdownBold(note)}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {phase.benchOperators.length > 0 && (
        <div className="sc-bench"><b>整备区</b><ul>{phase.benchOperators.map((op, i) => <li key={`${op.name}-${i}`}><button type="button" data-banned={isBanned(op.name) || undefined} onClick={() => onOp({ ...op, role: '整备区' })}><Face name={op.name} tier={op.tier} />{op.name}</button></li>)}</ul></div>
      )}
      {phase.keyActions.length > 0 && <ul className="lines">{phase.keyActions.map((l, i) => <li key={i}>{stripMarkdownBold(l)}</li>)}</ul>}
    </article>
  );
}

function Sheet({ s, comp, catalog }: { s: PlazaStore; comp: MetaCompGuide; catalog: SeasonCatalog }) {
  const { currentRound: round, setCurrentRound: setRound, banState: bans } = s;
  const lead = leadOf(comp);
  const cloudId = comp.cloudCompId || comp.id;
  const [op, setOp] = useState<GuideOperator | null>(null);
  const [made, setMade] = useState<RenderedInfographicResult | null>(null);
  const [making, setMaking] = useState<'busy' | 'fail' | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const rows = useMemo(() => {
    let last = '';
    return buildRoundTimelineRows(comp).map(r => {
      const phaseName = getRecommendedPaceForRound(comp, r.round).activePhaseName;
      // 同一段指令横跨几回合时，后面几回合改用该回合自己的要点
      const phase = comp.phases.find(p => p.phaseName === phaseName) ?? comp.phases[0];
      let text = r.fullText !== last ? r.fullText : r.displayText;
      last = r.fullText;
      if (!text || text === phaseName || text === phaseLabel(phaseName)) text = phase?.covenantTarget ? `作者没有单独写这一回合，继续凑 ${phase.covenantTarget}。` : '作者没有单独写这一回合，延续上一回合的打法。';
      return { ...r, text, phase, phaseName, label: phase && sameText(phaseLabel(phaseName), phase.rounds) ? '' : phaseLabel(phaseName) };
    });
  }, [comp]);

  const ev = useMemo(() => evaluateCompUnderBans(comp, bans), [bans, comp]);
  const bannedKeys = useMemo(() => new Set(bans.bannedOperators.flatMap(n => [normalizeBanOperatorName(n), normalizeOpKey(n)]).filter(Boolean)), [bans.bannedOperators]);
  const isBanned = useCallback((raw: string) => {
    const parts = raw.split(/[/／]/).map(p => p.trim()).filter(Boolean);
    return bannedKeys.size > 0 && parts.length > 0 && parts.every(p => bannedKeys.has(normalizeBanOperatorName(p)) || bannedKeys.has(normalizeOpKey(p)));
  }, [bannedKeys]);
  const pacts = comp.covenants.map(pactTag);
  const hitPact = (raw: string) => bans.bannedCovenants.some(n => raw.includes(n));
  const hit = pacts.some(p => hitPact(p.raw)) || comp.phases.some(p => [...p.fieldOperators, ...p.benchOperators].some(o => isBanned(o.name)));
  const showBan = s.totalBanCount > 0 && (ev.blockedReasons.length > 0 || ev.status !== 'optimal' || hit);

  const coreKeys = useMemo(() => new Set([...(comp.coverOps ?? []), ...(comp.banPolicy?.criticalOperators ?? [])].map(normalizeOpKey)), [comp]);
  const warnings = useMemo(() => [...new Set([comp.strategistTip, ...comp.equipmentTips, ...comp.phases.flatMap(p => p.keyActions)]
    .filter(l => l && (isCorrection(l) || /卸模组|下掉模组|拆模组|进图前|带[123]技能|切[123]技能/.test(l))))].slice(0, 3), [comp]);
  const equips = useMemo(() => extractCompFeaturedEquips(comp, catalog.equips, 6), [catalog.equips, comp]);
  const { summary, highlight, tips } = useMemo(() => {
    const raw = stripMarkdownBold(loadoutSummary(comp)).trim();
    const high = stripMarkdownBold(comp.coreHighlight || '').trim();
    const hasBody = Boolean(high) || comp.equipmentTips.some(t => t.trim());
    const showRaw = raw && !(raw === GENERIC_LOADOUT_FALLBACK && hasBody) ? raw : '';
    const showHigh = high !== showRaw ? high : '';
    return { summary: showRaw, highlight: showHigh, tips: deduplicateEquipmentTips(comp.equipmentTips, comp.phases.map(p => p.phaseName), comp.phases.flatMap(p => [...p.fieldOperators, ...p.benchOperators].map(o => o.name)), [showRaw, showHigh].filter(Boolean)) };
  }, [comp]);

  const positions = s.allMapPositions[comp.id];
  const maps = useMemo(() => getConfiguredWorkshopMaps(positions, catalog), [catalog, positions]);
  const tiers = useMemo(() => new Map(comp.phases.flatMap(p => p.fieldOperators.filter(o => o.tier).map(o => [o.name, o.tier] as const))), [comp]);
  const stored = useResolvedLineupImage(comp.imageUrl);
  const image = stored || made?.previewDataUrl || '';
  const localOnly = comp.sourceKind === 'custom' && !comp.cloudCompId;
  const back = useCallback(() => s.navigate('/plaza', { restoreScroll: true }), [s.navigate]);

  useEscapeLayer(true, ESCAPE_PRIORITY.GUIDE, back, { allowMouseBack: true });

  const jump = useCallback((next: number) => {
    const r = Math.max(1, Math.min(15, next));
    setRound(r);
    const row = listRef.current?.querySelector(`[data-round="${r}"]`);
    row?.scrollIntoView({ block: 'center', behavior: document.documentElement.dataset.motion === 'off' ? 'instant' : 'smooth' });
  }, [setRound]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '')) return;
      if (hasBlockingEscapeLayer(ESCAPE_PRIORITY.POPOVER) || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      jump(round + (e.key === 'ArrowRight' ? 1 : -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [jump, round]);

  const make = async () => {
    setMaking('busy');
    try {
      setMade(await renderLineupInfographic(metaCompGuideToWorkshopLineup(comp, catalog, { targetSeasonId: comp.seasonId || (resolveCompSequence(comp.seasonId) === 'seq0' ? 'seq0' : undefined) })));
      setMaking(null);
    } catch {
      setMaking('fail');
    }
  };
  const edit = localOnly ? () => s.handleEditLocalDraft(comp.id) : () => void s.handleCloneToWorkshop(comp);
  const isFav = s.mergedFavorites.has(comp.id);
  const liked = s.likedSet.has(cloudId);
  const now = rows[round - 1];

  const stepper = (
    <div className="step">
      <button type="button" className="btn is-line" disabled={round <= 1} onClick={() => jump(round - 1)}><ArrowLeft size={16} />上一回合</button>
      <button type="button" className="btn" disabled={round >= 15} onClick={() => jump(round + 1)}>下一回合<ArrowRight size={16} /></button>
    </div>
  );

  return (
    <div className="sb" data-comp={comp.id}>
      <aside className="kv">
        <div className="kv-art"><img src={kv(lead.slug, 960)} srcSet={kvSet(lead.slug)} sizes="(max-width: 960px) 100vw, 44vw" alt="" width={1536} height={1024} fetchPriority="high" style={{ objectPosition: `${lead.focus[0]}% 50%` }} /></div>
        <button type="button" className="kv-back" onClick={back}><ArrowLeft size={17} />全部阵容</button>
        <Title text={stripMarkdownBold(comp.title)} />
        <div className="kv-bar">
          <ul>{pacts.slice(0, 5).map(p => <li key={p.raw} data-out={hitPact(p.raw) || undefined} title={p.raw}><Emblem name={p.name} size={20} />{p.count} {p.name}</li>)}</ul>
          <div className="kv-acts">
            {!localOnly && <button type="button" aria-pressed={liked} aria-label={`点赞，当前 ${comp.likeCount ?? 0}`} onClick={() => s.handleToggleLike(cloudId)}><Heart size={19} fill={liked ? 'currentColor' : 'none'} />{comp.likeCount ?? 0}</button>}
            <button type="button" aria-pressed={isFav} onClick={() => s.handleToggleFavorite(comp.id)}><Star size={19} fill={isFav ? 'currentColor' : 'none'} />{isFav ? '已收藏' : '收藏'}</button>
            {s.isDesktopViewport && <button type="button" onClick={edit}><PenTool size={18} />{localOnly ? '编辑并发布' : '拿来改'}</button>}
            <button type="button" className="btn is-yel" onClick={() => void s.handleCopyShareCode(comp)}><Copy size={17} />复制分享码</button>
          </div>
        </div>
      </aside>

      <div className="sb-main">
        <Peg className="sb-peg" />
        <div className="sb-intro">
          <p className="sb-meta"><span>{resolveCompSequence(comp.seasonId) === 'seq1' ? '序列 Ⅰ' : '序列 0'}</span><span>{comp.difficulty}</span><span>{byline(comp)}</span></p>
          <p className="sb-sub">{stripMarkdownBold(comp.subtitle)}</p>
          {comp.strategist && <div className="sb-strat"><StrategyBadge text={comp.strategist} />{comp.strategistTip && comp.strategistTip !== comp.subtitle && <p>{stripMarkdownBold(comp.strategistTip)}</p>}</div>}
          {showBan && (
            <div className="alert" data-status={ev.status} role="alert"><b>本局禁选：{ev.statusLabel}</b>{ev.blockedReasons.length > 0 && <p>{ev.blockedReasons.join('；')}</p>}{ev.pivotAdvice && <p>{stripMarkdownBold(ev.pivotAdvice)}</p>}</div>
          )}
          {warnings.length > 0 && <div className="prep"><b>进图前先确认</b><ul>{warnings.map((w, i) => <li key={i}>{stripMarkdownBold(w)}</li>)}</ul></div>}
        </div>

        <section id="rounds" aria-labelledby="rounds-h">
          <div className="sb-head is-sticky"><h2 id="rounds-h">十五回合分镜</h2>{stepper}</div>
          <div className="cut-cols" aria-hidden="true"><span>回合</span><span>场上</span><span>这回合做什么</span><span>本</span></div>
          <ol className="cuts" ref={listRef}>
            {rows.map((r, i) => (
              <li key={r.round} className="cut" data-round={r.round} data-state={r.round === round ? 'now' : r.round < round ? 'past' : undefined} data-scene={i === 0 || rows[i - 1].phaseName !== r.phaseName || undefined}>
                <button type="button" className="cut-no" aria-current={r.round === round ? 'step' : undefined} aria-label={`第 ${r.round} 回合`} onClick={() => setRound(r.round)}>{r.round}</button>
                <div className="cut-frame" data-time={timeOf(r.round)}>
                  {(r.phase?.fieldOperators ?? []).slice(0, 9).map((o, k) => <button key={`${o.name}-${k}`} type="button" aria-label={`查看${o.name}`} data-banned={isBanned(o.name) || undefined} onClick={() => setOp(o)}><Face name={o.name} tier={o.tier} eager={i < 6} /></button>)}
                </div>
                <div className="cut-text">{(i === 0 || rows[i - 1].phaseName !== r.phaseName) && r.label && <b>{r.label}</b>}<p><DerivedText text={r.text} /></p></div>
                <div className="cut-lv">{r.badge.tier}{r.badge.isLevelUp && <small>升本</small>}</div>
              </li>
            ))}
          </ol>
          <p className="fine">{ROUND_PACE_HINT}<span className="only-key">键盘左右方向键可以翻回合。</span></p>
        </section>

        <section id="scenes" aria-labelledby="scenes-h">
          <div className="sb-head"><h2 id="scenes-h">每一阶段谁在场</h2></div>
          {comp.phases.map((p, i) => <Scene key={p.phaseName} comp={comp} phase={p} prev={comp.phases[i - 1]} isNow={p.phaseName === now?.phaseName} coreKeys={coreKeys} isBanned={isBanned} onOp={setOp} />)}
        </section>

        <section id="gear" aria-labelledby="gear-h">
          <div className="sb-head"><h2 id="gear-h">出装</h2></div>
          {equips.length > 0 && <ul className="gear">{equips.map(e => <li key={e.name}><EquipIcon trapId={e.trapId} name={e.name} size={52} /><div><b>{e.name}</b><small>{e.covenant ? `转职 ${e.covenant}` : e.category}</small>{e.normalDesc && <p>{e.normalDesc}</p>}</div></li>)}</ul>}
          {summary && <p className="gear-sum"><Marked text={summary} /></p>}
          {highlight && <p className="gear-sum"><Marked text={highlight} /></p>}
          {tips.length > 0 && <ul className="lines">{tips.map((t, i) => <li key={i}><Marked text={t} /></li>)}</ul>}
          {!equips.length && !summary && !highlight && !tips.length && <p className="empty">作者没有写出装。</p>}
        </section>

        <section id="stage" aria-labelledby="stage-h">
          <div className="sb-head"><h2 id="stage-h">{maps.length ? '站位与一图流' : '一图流'}</h2>
            <div className="step">
              {made && <button type="button" className="btn is-line" onClick={() => downloadPngBlob(made.pngBlob, buildInfographicFilename(comp.title))}><Download size={16} />下载 PNG</button>}
              <button type="button" className={image ? 'btn is-line' : 'btn'} disabled={making === 'busy'} onClick={() => void make()}>{making === 'busy' ? '生成中…' : image ? '重新生成' : '生成一图流'}</button>
            </div>
          </div>
          {making === 'fail' && <p className="msg is-error" role="alert">一图流没有生成成功，请再试一次。</p>}
          {!image && <p className="onepage-none">把整套攻略排成一张图，发群或存手机都方便。图片在你的浏览器里直接生成，不会上传。</p>}
          {maps.length > 0 && positions && <WorkshopMapPreview mapPositions={positions} catalog={catalog} unitTiers={tiers} />}
          {image
            && <button type="button" className="onepage" aria-label="放大查看一图流" onClick={() => s.handleOpenLightboxImage(image, comp.title)}><img src={image} alt={`${comp.title} 一图流`} loading="lazy" onError={e => { advanceMediaElementFallback(e.currentTarget, comp.imageUrl || image); }} /></button>}
        </section>

        <section id="talk" aria-label="阵容讨论">
          {localOnly
            ? <div className="draft"><b>这套还只存在你的浏览器里</b><p>发布到广场后，其他人才能看到、点赞和评论。</p>{s.isDesktopViewport && <button type="button" className="btn" onClick={edit}>去配阵发布</button>}</div>
            : <CompCommentsPanel compId={cloudId} session={s.plazaSession} onRequireAuth={s.handleRequireAuth} onCommentCountChange={s.handleCommentCountChange} />}
        </section>
      </div>

      <div className="remote" role="group" aria-label="跟打回合">
        <button type="button" aria-label="上一回合" disabled={round <= 1} onClick={() => jump(round - 1)}><ArrowLeft size={22} /></button>
        <button type="button" className="remote-now" onClick={() => jump(round)}><b>第 {round} 回合<i>{now?.badge.label}</i></b><span>{now?.text.replace(/^【推导】/, '')}</span></button>
        <button type="button" aria-label="下一回合" disabled={round >= 15} onClick={() => jump(round + 1)}><ArrowRight size={22} /></button>
      </div>

      {op && <DesktopDialog title={op.name} onClose={() => setOp(null)} dialogClassName="is-wide"><OperatorDetails operator={{ ...op, note: op.note?.replace(/^(\d技能)(?: · (\S+))?\s+(?=\1)/, (_, __, eq) => (eq ? `${eq}。` : '')) }} equipmentTips={comp.equipmentTips} compId={comp.id} /></DesktopDialog>}
    </div>
  );
}

export default function Storyboard({ s }: { s: PlazaStore }) {
  const [late, setLate] = useState(false);
  const id = s.route.view === 'comp' ? s.route.compId : '';
  useEffect(() => {
    setLate(false);
    const t = window.setTimeout(() => setLate(true), 7000);
    return () => window.clearTimeout(t);
  }, [id]);
  if (s.activeComp && s.seasonCatalog) return <Sheet key={s.activeComp.id} s={s} comp={s.activeComp} catalog={s.seasonCatalog} />;
  return (
    <div className="loading">
      {late && !s.activeComp
        ? <><h1 data-view-heading tabIndex={-1}>没有找到这套阵容</h1><p>它可能已被作者删除，或者链接不完整。</p><button type="button" className="btn" onClick={() => s.navigate('/plaza')}>看全部阵容</button></>
        : <><Peg /><p role="status">正在取这套阵容</p></>}
    </div>
  );
}
