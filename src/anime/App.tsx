import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, BookOpen, Clapperboard, Home as HomeIcon, Menu, PenTool, Settings2, X } from 'lucide-react';
import { PlazaChunkBoundary } from '../plaza/lazyWithRetry';
import type { PlazaRoute } from '../plaza/plazaRoute';
import { Credits } from './Credits';
import { ActivityCenterModal, AnnouncementCenterModal, AuthModal, Board, Desk, Episodes, hintView, Lightbox, Manual, Ratings, Settei, Storyboard } from './lazyViews';
import { DownloadDialog } from './ui/Downloads';
import { BanOperatorsDialog, ImportDialog, ShareDialog, StageDialog } from './ui/Dialogs';
import { Go, Peg } from './ui/bits';
import { usePlaza } from './usePlaza';
import { Home } from './views/Home';

type View = PlazaRoute['view'];
const NAV: readonly [View, string, string][] = [
  ['home', '/', '首页'], ['plaza', '/plaza', '阵容'], ['workshop', '/workshop', '配阵'], ['wiki', '/wiki', '图鉴'],
  ['meta', '/meta', '周报'], ['board', '/board', '留言'], ['docs', '/docs', '手册'],
];
const TABS: readonly [View, string, string, typeof HomeIcon][] = [
  ['home', '/', '首页', HomeIcon], ['plaza', '/plaza', '阵容', Clapperboard], ['wiki', '/wiki', '图鉴', BookOpen], ['workshop', '/workshop', '配阵', PenTool],
];

/** 已打开过的页面保留在文档里，只切换显示，切回来时筛选与编辑进度都在。 */
function Scene({ on, mounted, name, label, children }: { on: boolean; mounted: boolean; name: string; label: string; children: ReactNode }) {
  if (!mounted) return null;
  return <div className={`scene scene-${name}`} hidden={!on}><PlazaChunkBoundary label={label}><Suspense fallback={<div className="loading" role="status"><Peg />正在换镜头</div>}>{children}</Suspense></PlazaChunkBoundary></div>;
}

/** 提示条放进顶层，弹窗打开时也看得见。 */
function Toast({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el?.showPopover) return;
    if (el.matches(':popover-open')) el.hidePopover();
    if (text) el.showPopover();
  }, [text]);
  return <div ref={ref} popover="manual" className="toast" role="status" data-on={Boolean(text)}>{text}</div>;
}

export function App() {
  const s = usePlaza();
  const { route } = s;
  const [stageOpen, setStageOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const active: View = route.view === 'comp' ? 'plaza' : route.view;
  const ann = s.announcements;
  const banner = route.view === 'home' ? ann.state.banner : undefined;
  const unread = ann.state.items.some(a => !a.readAt) || undefined;
  useEffect(() => setMenuOpen(false), [route]);
  const pageName = route.view === 'comp' ? s.activeComp?.title ?? '阵容' : route.view === 'home' ? '' : NAV.find(n => n[0] === route.view)![2];
  useEffect(() => { document.title = pageName ? `${pageName} · 卫戍协议` : '卫戍协议 · 阵容、跟打与图鉴'; }, [pageName]);
  const account = s.plazaSession?.user.nickname;
  const activity = s.activityCenter;
  const news = activity.state.unread || activity.state.newPrize || undefined;
  const openAuth = () => s.setAuthModal({ open: true });

  return (
    <>
      <a className="skip" href="#main">跳到正文</a>
      {banner && (
        <div className="notice" role="region" aria-label="站点公告">
          <button type="button" className="notice-text" onClick={() => ann.show(banner.id)}><b>公告</b><span>{banner.title}</span></button>
          <button type="button" aria-label="收起公告，可在页尾重新查看" onClick={ann.feed.collapse}><X size={16} /></button>
        </div>
      )}
      <header className="wp-header top" data-view={route.view}>
        <Go to="/" go={s.navigate} className="logo" aria-label="卫戍协议，回到首页"><Peg />卫戍协议</Go>
        <nav aria-label="主导航" className="top-nav">
          {NAV.map(([v, to, label]) => <Go key={v} to={to} go={s.navigate} onHover={() => hintView(v)} aria-current={active === v ? 'page' : undefined}>{label}</Go>)}
        </nav>
        <div className="top-end">
          <button type="button" className="only-wide" onClick={() => s.setDownloadOpen(true)}>下载客户端</button>
          <button type="button" className="only-wide" onClick={() => s.setImportOpen(true)}>导入分享码</button>
          <button type="button" className="only-wide has-news" data-news={unread} aria-label={ann.button['aria-label']} onClick={ann.button.onClick}>公告</button>
          <button type="button" className="only-wide has-news" data-news={news} aria-label={activity.button['aria-label']} onClick={activity.button.onClick}>活动</button>
          <button type="button" className="only-wide icon-btn" aria-label="显示设置" onClick={() => setStageOpen(true)}><Settings2 size={19} /></button>
          <button type="button" className={account ? 'btn is-line top-user' : 'btn'} onClick={openAuth}>{account || '登录'}</button>
        </div>
      </header>

      {/* 手册与图鉴的组件自带 <main>，那两页由它们充当主区域 */}
      <div id="main" role={route.view === 'docs' || route.view === 'wiki' ? undefined : 'main'} data-view={route.view}>
        <Scene name="home" label="首页" on={route.view === 'home'} mounted={s.isViewMounted('home')}><Home s={s} /></Scene>
        <Scene name="plaza" label="阵容列表" on={route.view === 'plaza'} mounted={s.isViewMounted('plaza')}><Episodes s={s} /></Scene>
        <Scene name="comp" label="阵容详情" on={route.view === 'comp'} mounted={route.view === 'comp'}><Storyboard s={s} /></Scene>
        <Scene name="workshop" label="配阵" on={route.view === 'workshop'} mounted={s.isViewMounted('workshop')}><Desk s={s} /></Scene>
        <Scene name="wiki" label="图鉴" on={route.view === 'wiki'} mounted={s.isViewMounted('wiki')}><Settei s={s} /></Scene>
        <Scene name="meta" label="周报" on={route.view === 'meta'} mounted={s.isViewMounted('meta')}><Ratings s={s} /></Scene>
        <Scene name="board" label="留言" on={route.view === 'board'} mounted={s.isViewMounted('board')}><Board s={s} /></Scene>
        <Scene name="docs" label="手册" on={route.view === 'docs'} mounted={s.isViewMounted('docs')}><Manual s={s} /></Scene>
      </div>

      {route.view !== 'workshop' && <Credits s={s} full={route.view === 'home'} onStage={() => setStageOpen(true)} />}

      <nav className="tabbar" aria-label="快捷导航">
        {TABS.map(([v, to, label, Icon]) => <Go key={v} to={to} go={s.navigate} aria-current={active === v ? 'page' : undefined}><Icon size={21} aria-hidden="true" />{label}</Go>)}
        <button type="button" aria-expanded={menuOpen} aria-controls="more-menu" onClick={() => setMenuOpen(v => !v)}><Menu size={21} aria-hidden="true" /><span className="has-news" data-news={news || unread}>更多</span></button>
      </nav>
      <div className="more" id="more-menu" hidden={!menuOpen}>
        {NAV.slice(4).map(([v, to, label]) => <Go key={v} to={to} go={s.navigate} aria-current={active === v ? 'page' : undefined}>{label}</Go>)}
        <button type="button" aria-label={ann.button['aria-label']} onClick={() => { setMenuOpen(false); ann.button.onClick(); }}><span className="has-news" data-news={unread}>公告</span></button>
        <button type="button" aria-label={activity.button['aria-label']} onClick={() => { setMenuOpen(false); activity.button.onClick(); }}><span className="has-news" data-news={news}>活动</span></button>
        <button type="button" onClick={() => { setMenuOpen(false); s.setImportOpen(true); }}>导入分享码</button>
        <button type="button" onClick={() => { setMenuOpen(false); s.setDownloadOpen(true); }}>下载客户端</button>
        <button type="button" onClick={() => { setMenuOpen(false); setStageOpen(true); }}>显示设置</button>
      </div>

      {s.showBackTop && route.view !== 'workshop' && <button type="button" className="to-top" aria-label="回到顶部" onClick={() => window.scrollTo({ top: 0, behavior: s.motionEnabled ? 'smooth' : 'instant' })}><ArrowUp size={20} /></button>}

      {s.importOpen && <ImportDialog s={s} />}
      {s.shareExportModal && <ShareDialog s={s} />}
      {s.opBanModalOpen && <BanOperatorsDialog s={s} />}
      {stageOpen && <StageDialog s={s} onClose={() => setStageOpen(false)} />}
      {s.downloadOpen && <DownloadDialog onClose={() => s.setDownloadOpen(false)} onCopied={s.notify} />}
      {ann.open && (
        <PlazaChunkBoundary label="公告中心" onError={ann.close}>
          <Suspense fallback={null}><AnnouncementCenterModal center={ann} onDownload={() => s.setDownloadOpen(true)} /></Suspense>
        </PlazaChunkBoundary>
      )}
      {activity.open && (
        <PlazaChunkBoundary label="活动中心" onError={activity.close}>
          <Suspense fallback={null}><ActivityCenterModal center={activity} onRequireAuth={s.handleRequireAuth} /></Suspense>
        </PlazaChunkBoundary>
      )}
      <Suspense fallback={null}>
        {s.authModal.open && (
          <AuthModal
            open
            session={s.plazaSession}
            hint={s.authModal.hint}
            onClose={() => s.setAuthModal({ open: false })}
            onSessionChange={s.handlePlazaSessionChange}
          />
        )}
        {s.lightboxImage && <Lightbox initialUrl={s.lightboxImage.url} initialTitle={s.lightboxImage.title} onClose={() => s.setLightboxImage(null)} />}
      </Suspense>
      <Toast text={s.toast} />
    </>
  );
}
