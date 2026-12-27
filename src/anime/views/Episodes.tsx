import { memo, useEffect, useState } from 'react';
import { Copy, Heart, MessageSquare, RefreshCw, Search, Star, Trash2, X } from 'lucide-react';
import '../css/episodes.css';
import { ALL_CORE_COVENANT_NAMES, ALL_SUB_COVENANT_NAMES, type MetaCompGuide } from '../../data/strongholdData';
import { SEQUENCE_OPTIONS } from '../../data/seasonMeta';
import { toggleCompSourceFilter, type CompSortMode, type CompSourceTag } from '../../desktop/compFavorites';
import type { CompBanEvaluation } from '../../utils/tacticalLogic';
import { CAST, kv, leadOf } from '../cast';
import { byline } from '../comp';
import { hintView } from '../lazyViews';
import { Go, Lineup, Pacts } from '../ui/bits';
import { Emblem } from '../ui/Emblem';
import { INITIAL_PLAZA_SOURCE_FILTER, LOCAL_SOURCE_FILTER, type PlazaStore } from '../usePlaza';

const SORTS: readonly [CompSortMode, string][] = [['fit', '本局适配'], ['likes', '点赞'], ['comments', '评论'], ['date', '最近更新']];
const LEVELS = ['全部', '新手轮椅', '进阶公式', '高难上限'];

/** 同一位主演的几集各取不同的镜头：按 id 稳定地选取景位置。 */
function framing(id: string) {
  let h = 7;
  for (const c of id) h = (h * 33 + c.charCodeAt(0)) >>> 0;
  return { scale: 1 + (h % 5) * 0.14, dx: ((h >> 3) % 5) * 5 - 10, dy: ((h >> 6) % 4) * 5 - 5 };
}

export function Frame({ comp, eager }: { comp: MetaCompGuide; eager?: boolean }) {
  const lead = leadOf(comp);
  const f = framing(comp.id);
  const at = `${lead.focus[0] + f.dx}% ${lead.focus[1] + f.dy}%`;
  return (
    <span className="frame" data-frame>
      <img src={kv(lead.slug, 480)} srcSet={`${kv(lead.slug, 480)} 480w, ${kv(lead.slug, 960)} 960w`} sizes="(max-width: 720px) 60vw, 300px" alt="" width={480} height={320} loading={eager ? 'eager' : 'lazy'} decoding="async" style={{ objectPosition: at, transformOrigin: at, scale: f.scale }} />
    </span>
  );
}

const Episode = memo(function Episode({ ev, eager, showFit, fav, liked, onOpen, onFav, onLike, onCopy, onDelete }: {
  ev: CompBanEvaluation; eager: boolean; showFit: boolean; fav: boolean; liked: boolean;
  onOpen(id: string): void; onFav(id: string): void; onLike(id: string): void; onCopy(comp: MetaCompGuide): void; onDelete(id: string): void;
}) {
  const { comp } = ev;
  const local = comp.id.startsWith('workshop-');
  const cloudId = comp.cloudCompId || comp.id;
  const out = showFit && ev.status === 'blocked';
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return undefined;
    const t = window.setTimeout(() => setSure(false), 3200);
    return () => window.clearTimeout(t);
  }, [sure]);
  return (
    <li className="ep" data-comp={comp.id} data-out={out || undefined}>
      <Frame comp={comp} eager={eager} />
      <div className="ep-main">
        <p className="ep-meta"><span>{comp.difficulty}</span><span>{byline(comp)}</span>{showFit && <strong className={`fit is-${ev.status}`}>{ev.statusLabel}</strong>}</p>
        <h2><Go to={`/comp/${encodeURIComponent(comp.id)}`} go={() => onOpen(comp.id)} onHover={() => hintView('comp')}>{comp.title}</Go></h2>
        <p className="ep-sub">{out && ev.blockedReasons[0] ? ev.blockedReasons[0] : comp.subtitle}</p>
      </div>
      <div className="ep-cast"><Lineup comp={comp} limit={8} /><Pacts comp={comp} /></div>
      <div className="ep-acts">
        {!(local && !comp.cloudCompId) && <button type="button" aria-pressed={liked} aria-label={`点赞，当前 ${comp.likeCount ?? 0}`} onClick={() => onLike(cloudId)}><Heart size={18} fill={liked ? 'currentColor' : 'none'} />{comp.likeCount ?? 0}</button>}
        {(comp.commentCount ?? 0) > 0 && <span aria-label={`${comp.commentCount} 条评论`}><MessageSquare size={17} />{comp.commentCount}</span>}
        <button type="button" aria-pressed={fav} aria-label={fav ? '取消收藏' : '收藏'} onClick={() => onFav(comp.id)}><Star size={18} fill={fav ? 'currentColor' : 'none'} /></button>
        <button type="button" aria-label="复制分享码" onClick={() => onCopy(comp)}><Copy size={17} /></button>
        {local && <button type="button" className={sure ? 'is-sure' : undefined} aria-label={sure ? '再点一次确认删除' : '删除本机阵容'} onClick={() => (sure ? onDelete(comp.id) : setSure(true))}><Trash2 size={17} />{sure && '确认删除'}</button>}
      </div>
    </li>
  );
});

function BanStrip({ s }: { s: PlazaStore }) {
  const { bannedCovenants, bannedOperators } = s.banState;
  const n = bannedCovenants.length + bannedOperators.length;
  return (
    <div className="strip">
      <button type="button" className="strip-head" aria-expanded={s.banPanelOpen} aria-controls="strip-body" onClick={() => s.setBanPanelOpen(v => !v)}>
        <b>本局禁选</b><span>{n ? [...bannedCovenants, ...bannedOperators].join('、') : '还没有选。选好后，会按能不能玩重新排序'}</span><em>{s.banPanelOpen ? '收起' : '修改'}</em>
      </button>
      {s.banPanelOpen && (
        <div id="strip-body" className="strip-body">
          <div className="subs">{ALL_CORE_COVENANT_NAMES.map(c => <button key={c} type="button" className="chip" aria-pressed={bannedCovenants.includes(c)} aria-label={`禁用${c}`} onClick={() => s.handleToggleBan(c)}><Emblem name={c} size={20} />{c}</button>)}</div>
          <div className="subs">{ALL_SUB_COVENANT_NAMES.map(c => <button key={c} type="button" className="chip" aria-pressed={bannedCovenants.includes(c)} aria-label={`禁用${c}`} onClick={() => s.handleToggleBan(c)}><Emblem name={c} size={20} />{c}</button>)}</div>
          <div className="strip-end">
            <button type="button" className="btn is-line" onClick={() => s.setOpBanModalOpen(true)}>禁用干员{bannedOperators.length > 0 && ` ${bannedOperators.length}`}</button>
            <label className="check"><input type="checkbox" checked={s.banState.confirmed} onChange={e => { const { checked } = e.currentTarget; s.setBanState(p => ({ ...p, confirmed: checked })); }} />禁选名单已完整</label>
            {n > 0 && <button type="button" className="link is-red" onClick={() => s.setBanState({ bannedCovenants: [], bannedOperators: [], confirmed: false })}>清空</button>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function Episodes({ s }: { s: PlazaStore }) {
  const source = s.sourceFilter.all ? 'all' : s.sourceFilter.tags[0];
  const c = s.plazaSourceCounts;
  const sources: readonly ['all' | CompSourceTag, string][] = [['all', `全部 ${c.all}`], ['online', `线上共创 ${c.online}`], ['local', `本地与内置 ${c.local}`], ['favorite', `收藏 ${c.favorite}`]];
  const anyBan = s.totalBanCount > 0;
  const filtering = Boolean(s.searchQuery || s.coreCovFilter || s.difficulty !== '全部');
  const reset = () => { s.setSearchQuery(''); s.setCoreCovFilter(''); s.setDifficulty('全部'); s.setSourceFilter({ all: true, tags: [] }); };
  const setSeq = (id: 'seq1' | 'seq0') => {
    s.setSequence(id);
    // 序列 0 只有内置阵容，序列 Ⅰ 以线上共创为主
    if (source !== 'all' && source !== 'favorite') s.setSourceFilter(id === 'seq0' ? LOCAL_SOURCE_FILTER : INITIAL_PLAZA_SOURCE_FILTER);
  };
  const loading = s.syncing && !s.filtered.length;

  return (
    <div className="eps">
      <header className="eps-head">
        <h1 data-view-heading tabIndex={-1}>全部阵容</h1>
        <p role="status">{loading ? '正在取回线上阵容' : `${s.filtered.length} 套`}</p>
        <label className="search"><Search size={18} aria-hidden="true" /><input type="search" value={s.searchQuery} onChange={e => s.setSearchQuery(e.target.value)} placeholder="阵容、干员、盟约或作者" aria-label="搜索阵容" /></label>
      </header>

      <div className="leads" role="group" aria-label="按核心盟约筛选">
        {CAST.map(m => (
          <button key={m.name} type="button" className="lead-btn" aria-pressed={s.coreCovFilter === m.name} onClick={() => s.setCoreCovFilter(s.coreCovFilter === m.name ? '' : m.name)} style={{ '--c': m.color, '--fx': m.face[0], '--fy': m.face[1] } as React.CSSProperties}>
            <span><img src={`/art/cel/${m.slug}-420.webp`} alt="" width={420} height={630} decoding="async" /></span>
            {m.name}<small>{s.coreCovCounts.get(m.name) ?? 0}</small>
          </button>
        ))}
      </div>

      <div className="eps-filters">
        <div className="seg" role="group" aria-label="赛季序列">{SEQUENCE_OPTIONS.map(o => <button key={o.id} type="button" aria-pressed={s.sequence === o.id} onClick={() => setSeq(o.id)}>{o.label.replace('I', 'Ⅰ')}</button>)}</div>
        <div className="seg" role="group" aria-label="来源">{sources.map(([id, label]) => <button key={id} type="button" aria-pressed={source === id} onClick={() => s.setSourceFilter(toggleCompSourceFilter(s.sourceFilter, id))}>{label}</button>)}</div>
        <div className="seg" role="group" aria-label="难度">{LEVELS.map(l => <button key={l} type="button" aria-pressed={s.difficulty === l} onClick={() => s.setDifficulty(l)}>{l === '全部' ? '全难度' : l}</button>)}</div>
        <label className="sort">排序<select value={s.sortMode} onChange={e => s.setSortMode(e.target.value as CompSortMode)}>{SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      </div>

      <BanStrip s={s} />

      {s.syncError && !s.syncAlertDismissed && (
        <p className="sync" role="alert"><span>线上阵容没有更新成功：{s.syncError}。现在显示的是上次保存的内容。</span><button type="button" className="link" disabled={s.syncing} onClick={() => void s.refreshPlaza()}>重试</button><button type="button" aria-label="关闭提示" onClick={() => s.setSyncAlertDismissed(true)}><X size={16} /></button></p>
      )}

      <ol className="ep-list" aria-busy={loading}>
        {s.visibleFiltered.map((ev, i) => (
          <Episode key={ev.comp.id} ev={ev} eager={i < 4} showFit={anyBan} fav={s.mergedFavorites.has(ev.comp.id)} liked={s.likedSet.has(ev.comp.cloudCompId || ev.comp.id)} onOpen={s.handleSelectComp} onFav={s.handleToggleFavorite} onLike={s.handleToggleLike} onCopy={s.handleCopyShareCode} onDelete={s.handleDeleteLocalLineup} />
        ))}
      </ol>
      {!s.filtered.length && !loading && (
        <div className="eps-none">
          {source === 'favorite' && !filtering ? <p>还没有收藏。点阵容右侧的星标，下次就能在这里找到。</p>
            : source === 'online' && s.sequence === 'seq0' ? <p>序列 0 没有线上共创阵容，看看本地与内置的。</p>
              : <p>没有符合这些条件的阵容。</p>}
          <button type="button" className="btn" onClick={reset}>清除筛选，看全部</button>
        </div>
      )}
      {s.hasMoreComps && <div ref={s.loadMoreSentinelRef} className="more-comps"><button type="button" className="btn is-line" onClick={() => s.setVisibleCompCount(n => n + 24)}>再看 {Math.min(24, s.filtered.length - s.visibleCompCount)} 套</button></div>}
      {!s.hasMoreComps && s.filtered.length > 0 && <p className="eps-end">以上是全部 {s.filtered.length} 套。<button type="button" className="link" disabled={s.syncing} onClick={() => void s.refreshPlaza(true)}><RefreshCw size={14} className={s.syncing ? 'p-spin' : undefined} />{s.syncing ? '正在更新' : '检查更新'}</button><button type="button" className="link" onClick={s.handleOpenWorkshopWithDefaultTemplate}>自己排一套</button></p>}
    </div>
  );
}
