import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, RefreshCw } from 'lucide-react';
import '../css/ratings.css';
import { EquipIcon } from '../../desktop/EquipIcon';
import { SEQUENCE_OPTIONS } from '../../data/seasonMeta';
import { REFERENCE_STRATEGIES } from '../../data/operatorReferenceMeta';
import {
  buildArchetypePlazaTarget, buildOperatorPlazaTarget, buildStrategyPlazaTarget, fetchMetaSummary, formatRatePercent, formatRoundAvg, getDefaultDifficulty, getDifficultyMeta,
  isLowSample, META_DIFFICULTY_OPTIONS, META_PLAY_TYPE_OPTIONS, META_WINDOW_OPTIONS, resolveArchetypeMeta, resolveEquipMeta, resolveOperatorMeta, resolveStrategyMeta, sortMetaLeaderboardRows,
  type MetaLeaderboardTab, type MetaPlayType, type MetaPlazaJumpTarget, type MetaSortableRow, type MetaSortDirection, type MetaSortKey, type MetaSummaryResponse, type MetaWindow,
} from '../../plaza/metaApi';
import { castOf } from '../cast';
import { Emblem } from '../ui/Emblem';
import { Face } from '../ui/OperatorAvatar';
import type { PlazaStore } from '../usePlaza';

type Rated = MetaSortableRow & { avgMaxRound?: number; avgBossDamageShare?: number };
interface Row { key: string; name: string; sub?: string; pic: ReactNode; extra?: ReactNode; target: MetaPlazaJumpTarget; r: Rated; low: boolean }

const TABS: readonly [MetaLeaderboardTab, string][] = [['archetypes', '盟约'], ['operators', '六星干员'], ['strategies', '策略分队']];

/** 统计接口里偶尔混进按 UTF-8 误读的 GBK 盟约名，还原回来。 */
function readable(key: string): string {
  if (!key || /[\u0000-\u007f\u4e00-\u9fff]/.test(key)) return key;
  try { return new TextDecoder('gbk', { fatal: true }).decode(new TextEncoder().encode(key)); } catch { return key; }
}

/** 换排序时，每位主演从原来的位置走到新名次。 */
function useShuffle(order: string, on: boolean) {
  const ref = useRef<HTMLOListElement>(null);
  const was = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const items = [...(ref.current?.children ?? [])] as HTMLElement[];
    for (const el of items) {
      const x = el.offsetLeft;
      const old = was.current.get(el.dataset.name!);
      if (on && old !== undefined && old !== x) el.animate([{ transform: `translateX(${old - x}px)` }, { transform: 'none' }], { duration: 420, easing: 'steps(8)' });
      was.current.set(el.dataset.name!, x);
    }
  }, [order, on]);
  return ref;
}

/** 十位主演站在自己的数字上：柱高就是当前排序的那一项。 */
function Stage({ rows, value, label, motion, go }: { rows: Row[]; value(r: Rated): number; label: string; motion: boolean; go(t: MetaPlazaJumpTarget): void }) {
  const ref = useShuffle(rows.map(r => r.name).join(), motion);
  const top = Math.max(...rows.map(r => value(r.r)), 0.01);
  return (
    <ol className="stage" ref={ref} aria-label={`十个核心盟约的${label}`}>
      {rows.map((row, i) => {
        const m = castOf(row.name)!;
        return (
          <li key={row.name} data-name={row.name} data-low={row.low || undefined} style={{ '--h': value(row.r) / top, '--fx': m.face[0], '--fy': m.face[1] } as CSSProperties}>
            <button type="button" onClick={() => go(row.target)} aria-label={`第 ${i + 1}，${row.name}，${label} ${formatRatePercent(value(row.r))}，查看攻略`}>
              <span className="stage-who"><img src={`/art/cel/${m.slug}-420.webp`} alt="" width={420} height={630} decoding="async" /></span>
              <span className="stage-col"><b>{formatRatePercent(value(row.r))}</b></span>
              <span className="stage-name"><i>{i + 1}</i>{row.name}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export default function Ratings({ s }: { s: PlazaStore }) {
  const { sequence: season, seasonCatalog: catalog } = s;
  const [playType, setPlayType] = useState<MetaPlayType>('ally');
  const [difficulty, setDifficulty] = useState(() => getDefaultDifficulty('ally'));
  const [range, setRange] = useState<MetaWindow>('30d');
  const [tab, setTab] = useState<MetaLeaderboardTab>('archetypes');
  const [picked, setPicked] = useState<MetaSortKey | null>(null);
  const [dir, setDir] = useState<MetaSortDirection>('desc');
  const [all, setAll] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [data, setData] = useState<MetaSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const force = useRef(false);

  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true);
    setError('');
    fetchMetaSummary({ season, playType, difficulty, window: range, bypassBrowserCache: force.current, signal: ctl.signal }).then(
      res => { if (!ctl.signal.aborted) { setData(res); setLoading(false); } },
      err => { if (!ctl.signal.aborted) { setError(err instanceof Error && err.message ? err.message : '网络没有响应'); setLoading(false); } },
    );
    force.current = false;
    return () => ctl.abort();
  }, [season, playType, difficulty, range, nonce]);

  const mode = getDifficultyMeta(playType, difficulty);
  const hasR14 = data?.hasR14 ?? mode.hasR14;
  const hasR15 = data?.hasR15 ?? mode.hasR15;
  const threshold = data?.lowSampleThreshold ?? 30;
  const rounds = data?.maxRounds ?? mode.maxRounds;
  const sortKey: MetaSortKey = picked && !(picked === 'r15ClearRate' && !hasR15) ? picked : tab === 'operators' ? 'pickRate' : 'clearRate';
  const clear = (r: Rated) => (hasR14 && r.r14ClearRate !== null ? r.r14ClearRate : r.clearRate);
  const valueOf = (r: Rated) => (sortKey === 'pickRate' ? r.pickRate : sortKey === 'r15ClearRate' ? r.r15ClearRate ?? 0 : clear(r));
  const clearLabel = hasR14 ? '守过 14 回合' : rounds === 9 ? '9 回合通关' : '通关率';
  const labels: Record<MetaSortKey, string> = { pickRate: '出场率', clearRate: clearLabel, r15ClearRate: '守过 15 回合' };
  const keys: MetaSortKey[] = hasR15 ? ['pickRate', 'clearRate', 'r15ClearRate'] : ['pickRate', 'clearRate'];

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const opt = { hasR14, hasR15, threshold, direction: dir };
    if (tab === 'archetypes') {
      return sortMetaLeaderboardRows(data.archetypes, sortKey, opt).map(r => {
        const name = resolveArchetypeMeta(readable(r.key), catalog).name;
        const m = castOf(name);
        return {
          key: r.key, name, r, low: isLowSample(r, threshold), target: buildArchetypePlazaTarget(readable(r.key), catalog), sub: `${r.sampleCount.toLocaleString()} 局`,
          pic: m ? <span className="who-cast" style={{ '--c': m.color, '--fx': m.face[0], '--fy': m.face[1] } as CSSProperties}><img src={`/art/cel/${m.slug}-420.webp`} alt="" width={420} height={630} loading="lazy" decoding="async" /></span> : <span className="who-emblem"><Emblem name={name} size={26} /></span>,
        };
      });
    }
    if (tab === 'operators') {
      return sortMetaLeaderboardRows(data.operators, sortKey, opt).map(r => {
        const { name } = resolveOperatorMeta(r.operatorId, catalog);
        return {
          key: r.operatorId, name, r, low: isLowSample(r, threshold), target: buildOperatorPlazaTarget(r.operatorId, catalog), sub: `${r.sampleCount.toLocaleString()} 场`,
          pic: <Face name={name} tier="VI" size="md" />,
          extra: r.topEquips.length ? <ul className="kit">{r.topEquips.slice(0, 4).map(e => { const eq = resolveEquipMeta(e.equipId, catalog); return <li key={e.equipId}><EquipIcon trapId={eq.trapId} name={eq.name} size={22} />{eq.name}<small>{formatRatePercent(e.share, 0)}</small></li>; })}</ul> : <span className="fine">没有集中的选择</span>,
        };
      });
    }
    return sortMetaLeaderboardRows(data.strategies, sortKey, opt).map(r => {
      const st = resolveStrategyMeta(r.strategyBandId, catalog, REFERENCE_STRATEGIES);
      return {
        key: r.strategyBandId, name: st.name, r, low: isLowSample(r, threshold), target: buildStrategyPlazaTarget(r.strategyBandId, catalog, REFERENCE_STRATEGIES), sub: `${r.sampleCount.toLocaleString()} 局`,
        pic: st.image ? <img className="who-strat" src={st.image} alt="" width={52} height={52} loading="lazy" decoding="async" /> : <span className="who-emblem"><Emblem name={st.name} size={26} /></span>,
      };
    });
  }, [data, tab, sortKey, dir, hasR14, hasR15, threshold, catalog]);

  const cast = tab === 'archetypes' ? rows.filter(r => castOf(r.name)) : [];
  const o = data?.overview;
  const some = Boolean(o && o.totalMatches > 0);
  const ally = playType === 'ally';
  const LIMIT = 30;
  const shown = all ? rows : rows.slice(0, LIMIT);
  const sortBy = (k: MetaSortKey) => { setDir(k === sortKey ? (d => (d === 'desc' ? 'asc' : 'desc')) : 'desc'); setPicked(k); };
  const at = data?.generatedAt ? new Date(data.generatedAt) : null;

  return (
    <div className="rate" aria-busy={loading}>
      <header className="rate-head">
        <h1 data-view-heading tabIndex={-1}>全服周报</h1>
        {at && !Number.isNaN(+at) && <p>{at.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 更新</p>}
        <button type="button" className="btn is-line" disabled={loading} onClick={() => { force.current = true; setNonce(n => n + 1); }}><RefreshCw size={16} className={loading ? 'p-spin' : undefined} aria-hidden="true" />{loading ? '正在汇总' : '刷新'}</button>
      </header>

      <div className="rate-filters">
        <div className="seg" role="group" aria-label="赛季序列">{SEQUENCE_OPTIONS.map(q => <button key={q.id} type="button" aria-pressed={season === q.id} onClick={() => s.setSequence(q.id)}>{q.label.replace('I', 'Ⅰ')}</button>)}</div>
        <div className="seg" role="group" aria-label="统计时间">{META_WINDOW_OPTIONS.map(w => <button key={w.id} type="button" aria-pressed={range === w.id} onClick={() => setRange(w.id)}>{w.label}</button>)}</div>
        <div className="seg" role="group" aria-label="游戏方式">{META_PLAY_TYPE_OPTIONS.map(p => <button key={p.id} type="button" aria-pressed={playType === p.id} onClick={() => { setPlayType(p.id); setDifficulty(getDefaultDifficulty(p.id)); }}>{p.label}</button>)}</div>
        <div className="seg" role="group" aria-label="难度">{META_DIFFICULTY_OPTIONS[playType].map(d => <button key={d.id} type="button" aria-pressed={difficulty === d.id} title={d.hint} onClick={() => setDifficulty(d.id)}>{d.label.replace(/(\d)–(\d)/, '$1 至 $2').replace('规程等级', '规程 ')}</button>)}</div>
      </div>

      {some && o && (
        <p className="rate-sum">
          {range === '30d' ? '近 30 天' : '有记录以来'}的 <b>{o.totalMatches.toLocaleString()}</b> 局{mode.id === 'all' ? '' : mode.label.replace('规程等级', '规程 ')}里，
          {hasR14 ? <><b>{formatRatePercent(o.r14ClearRate ?? o.clearRate)}</b> 守过了第 14 回合{hasR15 && <>，<b>{formatRatePercent(o.r15ClearRate)}</b> 守住了第 15 回合</>}</> : <><b>{formatRatePercent(o.clearRate)}</b> 守满了 {rounds} 回合</>}
          ，平均走到第 <b>{o.avgMaxRound.toFixed(1)}</b> 回合。
        </p>
      )}

      {error && <div className="rate-none" role="alert"><p>周报没有取到：{error}</p><button type="button" className="btn" onClick={() => setNonce(n => n + 1)}>重试</button></div>}
      {!error && loading && !data && <p className="rate-none" role="status">正在汇总全服对局</p>}
      {!error && data && !some && !rows.length && (
        <div className="rate-none">
          <p>这个难度还没有足够的对局记录。</p>
          <div><button type="button" className="btn" onClick={() => { setDifficulty('all'); setRange('all'); }}>看全部难度与时间</button><button type="button" className="btn is-line" onClick={() => s.setDownloadOpen(true)}>下载客户端参与统计</button></div>
        </div>
      )}

      {!error && some && (
        <>
          <div className="rate-tabs">
            <div className="seg" role="group" aria-label="榜单">{TABS.map(([id, l]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => { setTab(id); setPicked(null); setDir('desc'); setAll(false); }}>{l}</button>)}</div>
            <div className="seg" role="group" aria-label="排序">{keys.map(k => <button key={k} type="button" aria-pressed={sortKey === k} title={sortKey === k ? '再点一次反过来排' : undefined} onClick={() => sortBy(k)}>{labels[k]}{sortKey === k && (dir === 'desc' ? <ArrowDown size={14} aria-label="从高到低" /> : <ArrowUp size={14} aria-label="从低到高" />)}</button>)}</div>
          </div>
          {cast.length > 2 && <Stage rows={cast} value={valueOf} label={labels[sortKey]} motion={s.motionEnabled} go={s.handleJumpToPlazaFromMeta} />}
          <table className="rank" data-tab={tab}>
            <caption className="sr">{TABS.find(t => t[0] === tab)![1]}榜，按{labels[sortKey]}排序</caption>
            <thead><tr><th scope="col">名次</th><th scope="col">{TABS.find(t => t[0] === tab)![1]}</th>{keys.map(k => <th key={k} scope="col" aria-sort={sortKey === k ? (dir === 'desc' ? 'descending' : 'ascending') : undefined}>{labels[k]}</th>)}<th scope="col">{tab === 'operators' ? '常带的装备' : ally && tab === 'archetypes' ? '场均削血' : '平均回合'}</th><th scope="col"><span className="sr">攻略</span></th></tr></thead>
            <tbody>
              {shown.map((row, i) => (
                <tr key={row.key} data-low={row.low || undefined}>
                  <td className="rank-no">{i + 1}</td>
                  <th scope="row"><span className="who">{row.pic}<span><b>{row.name}</b><small>{row.sub}{row.low && '，样本偏少'}</small></span></span></th>
                  {keys.map(k => { const v = k === 'pickRate' ? row.r.pickRate : k === 'r15ClearRate' ? row.r.r15ClearRate : clear(row.r); return <td key={k} className="rank-v" data-on={sortKey === k || undefined} data-label={labels[k]}><b>{formatRatePercent(v)}</b>{sortKey === k && <i aria-hidden="true" style={{ '--v': v ?? 0 } as CSSProperties} />}</td>; })}
                  <td className="rank-x" data-label={tab === 'operators' ? '' : ally && tab === 'archetypes' ? '场均削血' : '平均回合'}>{row.extra ?? (ally && tab === 'archetypes' ? formatRatePercent(row.r.avgBossDamageShare) : formatRoundAvg(row.r.avgMaxRound).replace(/ ?轮/, ''))}</td>
                  <td className="rank-go"><button type="button" className="link" aria-label={`查${row.name}的攻略`} onClick={() => s.handleJumpToPlazaFromMeta(row.target)}>查攻略<ArrowRight size={15} aria-hidden="true" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > shown.length && <div className="more-comps"><button type="button" className="btn is-line" onClick={() => setAll(true)}>展开全部 {rows.length} 名</button></div>}
          <p className="fine rate-note">数据来自客户端玩家匿名上传的对局，训练模式和单关挑战不计入。少于 {threshold} 局的排在后面，仅供参考。<button type="button" className="link" onClick={() => s.setDownloadOpen(true)}>下载客户端参与统计</button></p>
        </>
      )}
    </div>
  );
}
