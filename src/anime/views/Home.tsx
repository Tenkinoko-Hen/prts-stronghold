import { useState } from 'react';
import { ArrowRight, Heart, UserX } from 'lucide-react';
import { ALL_SUB_COVENANT_NAMES } from '../../data/strongholdData';
import { HOME_CATALOG_SUMMARY, SEQUENCE_OPTIONS } from '../../data/seasonMeta';
import { kv, kvSet } from '../cast';
import { byline } from '../comp';
import { Cast } from '../ui/CastRow';
import { hintView } from '../lazyViews';
import { DownloadList } from '../ui/Downloads';
import { Emblem } from '../ui/Emblem';
import { Go, Lineup, Pacts } from '../ui/bits';
import { Face } from '../ui/OperatorAvatar';
import type { PlazaStore } from '../usePlaza';

const BOOK = [
  ['operators', '干员', HOME_CATALOG_SUMMARY.activeOperatorsCount],
  ['covenants', '盟约', HOME_CATALOG_SUMMARY.coreCovenantsCount + HOME_CATALOG_SUMMARY.subCovenantsCount],
  ['weapons', '装备', HOME_CATALOG_SUMMARY.equipsCount],
  ['strategies', '策略家', HOME_CATALOG_SUMMARY.strategistsCount],
  ['bosses', '首领', HOME_CATALOG_SUMMARY.bossCount],
  ['tactical', '战场站位', HOME_CATALOG_SUMMARY.mapsCount],
] as const;

export function Home({ s }: { s: PlazaStore }) {
  const { bannedCovenants, bannedOperators } = s.banState;
  const subBanned = ALL_SUB_COVENANT_NAMES.filter(n => bannedCovenants.includes(n));
  const [subOpen, setSubOpen] = useState(subBanned.length > 0);
  const total = s.homeSeqEvaluations.length;
  const alive = s.homeSeqEvaluations.filter(e => e.status !== 'blocked').length;
  const anyBan = bannedCovenants.length + bannedOperators.length > 0;
  const picks = s.homeQuickPicks.filter(e => e.status !== 'blocked');
  const gone = [...bannedCovenants, ...bannedOperators];

  const openPlaza = () => {
    s.setSequence(s.activeHomeSequence);
    if (s.activeHomeSequence === 'seq0') s.setSourceFilter({ all: false, tags: ['local'] });
    else s.setSourceFilter({ all: true, tags: [] });
    s.setCoreCovFilter('');
    s.setSearchQuery('');
    s.navigate('/plaza', { resetScroll: true });
  };

  return (
    <>
      <section className="pick" aria-labelledby="pick-title">
        <div className="pick-head">
          <h1 id="pick-title" data-view-heading tabIndex={-1}>这局禁了谁？</h1>
          <p>点一下，把被禁的盟约请下场</p>
          <div className="pick-tools">
            <div className="seg" role="group" aria-label="赛季序列">
              {SEQUENCE_OPTIONS.map(o => <button key={o.id} type="button" aria-pressed={s.activeHomeSequence === o.id} onClick={() => s.setHeroSequenceManual(o.id)}>{o.label.replace('I', 'Ⅰ')}</button>)}
            </div>
            <button type="button" aria-expanded={subOpen} aria-controls="sub-pacts" onClick={() => setSubOpen(v => !v)}>附加盟约 {subBanned.length ? `${subBanned.length}/16` : '16'}</button>
            <button type="button" onClick={() => s.setOpBanModalOpen(true)}>禁用干员{bannedOperators.length > 0 && ` ${bannedOperators.length}`}</button>
            <button type="button" className="is-red" disabled={!anyBan} onClick={() => s.setBanState({ bannedCovenants: [], bannedOperators: [], confirmed: false })}>清空</button>
          </div>
        </div>

        <Cast banned={bannedCovenants} onToggle={s.handleToggleBan} />

        <div className="subs" id="sub-pacts" hidden={!subOpen}>
          {ALL_SUB_COVENANT_NAMES.map(n => (
            <button key={n} type="button" className="chip" aria-pressed={bannedCovenants.includes(n)} aria-label={`禁用${n}`} onClick={() => s.handleToggleBan(n)}><Emblem name={n} size={20} />{n}</button>
          ))}
        </div>
        {bannedOperators.length > 0 && (
          <ul className="benched" aria-label="已禁用的干员">
            {bannedOperators.map(n => <li key={n}><button type="button" aria-label={`恢复${n}`} onClick={() => s.handleToggleBanOperator(n)}><Face name={n} /><span>{n}</span></button></li>)}
          </ul>
        )}

        <div className="tonight">
          <div className="tally">
            <p className="tally-num" role="status"><b key={alive}>{alive}</b><span> / {total} 套还能玩</span></p>
            <p className="tally-note">{gone.length ? <>已避开{gone.slice(0, 6).join('、')}{gone.length > 6 && ` 等 ${gone.length} 项`}<br />按本局适配度从高到低排</> : <>还没有禁用任何盟约<br />先看这三套</>}</p>
            {anyBan && (
              <label className="check"><input type="checkbox" checked={s.banState.confirmed} onChange={e => { const { checked } = e.currentTarget; s.setBanState(p => ({ ...p, confirmed: checked })); }} />禁选名单已完整</label>
            )}
            <button type="button" className="btn" onClick={openPlaza} onPointerEnter={() => hintView('plaza')}>看全部 {alive} 套<ArrowRight size={16} /></button>
          </div>
          {picks.map(({ comp }) => (
            <article key={comp.id} className="tease" data-comp={comp.id}>
              <Go to={`/comp/${encodeURIComponent(comp.id)}`} go={() => s.handleSelectComp(comp.id)} onHover={() => hintView('comp')}>
                <p className="tease-meta"><span>{comp.difficulty}</span><span><Heart size={13} fill="currentColor" aria-label="点赞" /> {comp.likeCount ?? 0}<em>{byline(comp)}</em></span></p>
                <h2>{comp.title}</h2>
                <Lineup comp={comp} />
                <Pacts comp={comp} limit={3} />
              </Go>
            </article>
          ))}
          {!picks.length && <p className="tease-none"><UserX size={20} />能用的阵容都被禁掉了。放回一两个盟约，或去配阵自己排一套。</p>}
        </div>
      </section>

      <section className="client" aria-labelledby="client-title">
        <img className="client-art" src={kv('kazimierz', 960)} srcSet={kvSet('kazimierz')} sizes="(max-width: 900px) 100vw, 56vw" alt="" width={1536} height={1024} loading="lazy" decoding="async" />
        <div className="client-copy">
          <h2 id="client-title">打的时候，<br />让客户端盯着</h2>
          <ul>
            <li>开局识图读出禁选，直接给出还能玩的阵容</li>
            <li>四席战报、牌库余量和抽卡概率实时更新</li>
            <li>悬浮窗贴着游戏跟打，手机也能当副屏</li>
          </ul>
          <DownloadList onCopied={s.notify} />
          <p className="client-more"><button type="button" onClick={() => s.setDownloadOpen(true)}>版本区别与升级须知</button><Go to="/docs" go={s.navigate} onHover={() => hintView('docs')}>安装手册</Go></p>
        </div>
      </section>

      <section className="book" aria-labelledby="book-title">
        <h2 id="book-title">设定集</h2>
        <ul>
          {BOOK.map(([tab, label, n]) => <li key={tab}><Go to={`/wiki?tab=${tab}`} go={s.navigate} onHover={() => hintView('wiki')}><b>{n}</b><span>{label}</span></Go></li>)}
        </ul>
      </section>
    </>
  );
}
