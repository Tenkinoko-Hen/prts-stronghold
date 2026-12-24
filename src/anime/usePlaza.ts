// 状态与接口逻辑，抽取自 src/plaza/PlazaApp.tsx（青逝痕 Tenkinoko 制作，MIT）。
// 只搬运数据、登录、收藏、点赞、分享码与路由行为，不含任何界面。
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  ALL_CORE_COVENANT_NAMES,
  META_COMPS,
  type MetaCompGuide,
  type OperatorPlacement,
} from '../data/strongholdData';
import type { SeasonCatalog } from '../data/seasonCatalog';
import {
  CURRENT_SEASON_ID,
  CURRENT_SEQUENCE_ID,
  HOME_CATALOG_SUMMARY,
  isShareCodeInputLite,
  resolveCompSequence,
  type CompSequenceId,
} from '../data/seasonMeta';
import {
  classifyBannedOperators,
  normalizeBanOperatorName,
  rankCompsByBanState,
  VISIBLE_BAN_OPERATORS,
  type BanPickState,
} from '../utils/tacticalLogic';
import { matchesOperatorQuery } from '../data/operatorSearchAlias';
import {
  filterAndSortEvaluations,
  loadFavoriteCompIds,
  resolveCompSourceKind,
  saveFavoriteCompIds,
  type CompSortMode,
  type CompSourceFilterState,
} from '../desktop/compFavorites';
import type { WorkshopFormation, WorkshopLineup } from '../desktop/lineupWorkshopModel';
import { migrateInlineLineupImages, migrateSingleLineup } from '../desktop/lineupImageStore';
import {
  deleteSavedWorkshopLineup,
  importSavedWorkshopLineup,
  loadSavedWorkshopLineups,
  parseImportedWorkshopLineupJson,
  upsertSavedWorkshopLineup,
} from '../desktop/lineupWorkshopStorage';
import type { PactReferenceTab } from '../components/PactEncyclopediaHub';
import {
  fetchMe,
  fetchPlazaCompDetail,
  loadStoredPlazaSession,
  PlazaApiError,
  saveStoredPlazaSession,
  votePlazaComp,
  type PlazaCompRecord,
  type PlazaSession,
} from '../shared/plazaApi';
import type { PlazaCacheState } from '../shared/plazaSyncStore';
import {
  applyOptimisticFavoriteCache,
  reconcileSyncedCacheWithFavoriteGuards,
  restoreFavoriteCacheSnapshot,
  setLocalFavoriteInList,
  type FavoriteMutationGuard,
} from '../plaza/plazaFavoriteSync';
import {
  applyFontScaleKeyboardEvent,
  readFontScale,
  subscribeFontScale,
  type FontScaleId,
} from '../shared/fontScale';
import { parsePlazaRoute, type PlazaRoute } from '../plaza/plazaRoute';
import { parsePlazaFilterQuery, type MetaPlazaJumpTarget } from '../plaza/metaApi';
import { copyTextWithFallback } from '../shared/clipboard';
import {
  fetchLiveSponsors,
  readCachedLiveSponsors,
  reportSiteVisit,
  RESOLVED_SPONSOR_ENTRIES,
  type ResolvedSponsorEntry,
} from '../plaza/plazaSponsors';
import { preloadView } from './lazyViews';

const isShown = (el: HTMLElement) => el.getClientRects().length > 0;
/** 当前可见的、属于某套阵容的缩略图。 */
const findFrame = (compId: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-comp="${CSS.escape(compId)}"] [data-frame]`)].find(isShown) ?? null;

const loadSeasonCatalogModule = () => import('../data/seasonCatalog');
const loadWorkshopModelModule = () => import('../desktop/lineupWorkshopModel');
const loadPlazaSyncStoreModule = () => import('../shared/plazaSyncStore');
const loadLineupShareCodeModule = () => import('../shared/lineupShareCode');

const EMPTY_PLAZA_CACHE: PlazaCacheState = {
  lastSyncAt: '',
  itemsById: {},
  likedIds: [],
  favoritedIds: [],
};

type VotePlazaCompWithActive = (
  token: string,
  compId: string,
  kind: 'upvote' | 'favorite' | 'report',
  desiredActive?: boolean,
) => ReturnType<typeof votePlazaComp>;
const callVotePlazaComp = votePlazaComp as VotePlazaCompWithActive;

const MOTION_STORAGE_KEY = 'prts-plaza-motion';

function readInitialMotionEnabled(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.motion) {
    return document.documentElement.dataset.motion !== 'off';
  }
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(MOTION_STORAGE_KEY) : null;
    if (saved === 'off') return false;
    if (saved === 'on') return true;
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return true;
}

function useIsDesktopViewport(breakpoint = 960): boolean {
  const [wide, setWide] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= breakpoint));
  useEffect(() => {
    const onResize = () => setWide(window.innerWidth >= breakpoint);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [breakpoint]);
  return wide;
}

export const INITIAL_PLAZA_SOURCE_FILTER: CompSourceFilterState = { all: false, tags: ['online'] };
import { useActivityCenter } from '../shared/activityApi';
import { useAnnouncementCenter } from '../shared/announcementApi';
export const LOCAL_SOURCE_FILTER: CompSourceFilterState = { all: false, tags: ['local'] };
const PLAZA_BATCH_SIZE = 24;

function stripMarkdownBold(text: string): string {
  if (!text || !text.includes('**')) return text;
  return text.replace(/\*\*([^*\n]+?)\*\*/g, '$1').replace(/\*\*/g, '');
}

function cleanCompCardText(comp: MetaCompGuide): MetaCompGuide {
  const titleClean = stripMarkdownBold(comp.title);
  const subtitleClean = stripMarkdownBold(comp.subtitle);
  const highlightClean = stripMarkdownBold(comp.coreHighlight);
  const stratTipClean = stripMarkdownBold(comp.strategistTip);
  const tipsDirty = comp.equipmentTips.some(t => t.includes('**'));
  const phasesDirty = comp.phases.some(p => p.keyActions.some(a => a.includes('**')));
  const paceDirty = comp.roundPace.some(r => r.action.includes('**'));
  if (
    titleClean === comp.title
    && subtitleClean === comp.subtitle
    && highlightClean === comp.coreHighlight
    && stratTipClean === comp.strategistTip
    && !tipsDirty
    && !phasesDirty
    && !paceDirty
  ) {
    return comp;
  }
  return {
    ...comp,
    title: titleClean,
    subtitle: subtitleClean,
    coreHighlight: highlightClean,
    strategistTip: stratTipClean,
    equipmentTips: tipsDirty ? comp.equipmentTips.map(stripMarkdownBold) : comp.equipmentTips,
    phases: phasesDirty
      ? comp.phases.map(p => (
        p.keyActions.some(a => a.includes('**'))
          ? { ...p, keyActions: p.keyActions.map(stripMarkdownBold) }
          : p
      ))
      : comp.phases,
    roundPace: paceDirty
      ? comp.roundPace.map(r => (r.action.includes('**') ? { ...r, action: stripMarkdownBold(r.action) } : r))
      : comp.roundPace,
  };
}

export function usePlaza() {
  const isDesktopViewport = useIsDesktopViewport(960);
  const [motionEnabled, setMotionEnabled] = useState<boolean>(readInitialMotionEnabled);
  const [fontScale, setFontScale] = useState<FontScaleId>(() => readFontScale());
  useEffect(() => subscribeFontScale(setFontScale), []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const next = applyFontScaleKeyboardEvent(e, { releaseAtBoundary: true });
      if (next) setFontScale(next);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const [route, setRoute] = useState<PlazaRoute>(() =>
    parsePlazaRoute(window.location),
  );
  const [visitedViews, setVisitedViews] = useState<ReadonlySet<PlazaRoute['view']>>(
    () => new Set([route.view]),
  );
  const isViewMounted = (view: PlazaRoute['view']) => route.view === view || visitedViews.has(view);
  const [wikiTab, setWikiTab] = useState<PactReferenceTab>(() =>
    route.view === 'wiki' ? route.tab : 'operators',
  );
  const [showBackTop, setShowBackTop] = useState(false);
  const pendingScrollTargetRef = useRef<string | null>(null);
  const routeRef = useRef(route);
  routeRef.current = route;
  const plazaScrollYRef = useRef(0);
  const restorePlazaScrollRef = useRef(false);

  useEffect(() => {
    setVisitedViews(prev => (prev.has(route.view) ? prev : new Set([...prev, route.view])));
    if (route.view === 'wiki') {
      setWikiTab(route.tab);
    }
  }, [route]);

  const [seasonCatalog, setSeasonCatalog] = useState<SeasonCatalog | null>(null);
  const [workshopModelMod, setWorkshopModelMod] = useState<typeof import('../desktop/lineupWorkshopModel') | null>(null);
  const [plazaSyncMod, setPlazaSyncMod] = useState<typeof import('../shared/plazaSyncStore') | null>(null);
  const plazaSyncModRef = useRef<typeof import('../shared/plazaSyncStore') | null>(null);
  plazaSyncModRef.current = plazaSyncMod;
  const catalogBootPromiseRef = useRef<Promise<{
    catalog: SeasonCatalog;
    workshopModel: typeof import('../desktop/lineupWorkshopModel');
  }> | null>(null);
  const catalogUnsubRef = useRef<(() => void) | null>(null);

  const ensureCatalogAndWorkshop = useCallback(() => {
    if (!catalogBootPromiseRef.current) {
      catalogBootPromiseRef.current = Promise.all([loadSeasonCatalogModule(), loadWorkshopModelModule()])
        .then(([catalogMod, wmMod]) => {
          const current = catalogMod.getActiveSeasonCatalog();
          setSeasonCatalog(current);
          setWorkshopModelMod(() => wmMod);
          if (!catalogUnsubRef.current) {
            catalogUnsubRef.current = catalogMod.subscribeSeasonCatalog(() => {
              setSeasonCatalog(catalogMod.getActiveSeasonCatalog());
            });
          }
          return { catalog: current, workshopModel: wmMod };
        })
        .catch(err => {
          catalogBootPromiseRef.current = null;
          throw err;
        });
    }
    return catalogBootPromiseRef.current;
  }, []);

  useEffect(() => () => {
    catalogUnsubRef.current?.();
    catalogUnsubRef.current = null;
  }, []);

  const [plazaSession, setPlazaSession] = useState<PlazaSession | null>(() => loadStoredPlazaSession());
  const plazaAccountSeq = useRef(0);
  const [authModal, setAuthModal] = useState<{ open: boolean; hint?: string }>({ open: false });
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [plazaCache, setPlazaCache] = useState<PlazaCacheState>(EMPTY_PLAZA_CACHE);
  const plazaCacheRef = useRef<PlazaCacheState>(plazaCache);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncAlertDismissed, setSyncAlertDismissed] = useState(false);
  const [savedLocalLineups, setSavedLocalLineups] = useState<WorkshopLineup[]>(() => loadSavedWorkshopLineups());
  useEffect(() => {
    void migrateInlineLineupImages().then(changed => {
      if (changed) setSavedLocalLineups(loadSavedWorkshopLineups());
    });
  }, []);
  const [localFavorites, setLocalFavorites] = useState<string[]>(() => loadFavoriteCompIds());
  const localFavoritesRef = useRef<string[]>(localFavorites);
  const favoriteSeqRef = useRef(0);
  const favoriteGuardRef = useRef<Map<string, FavoriteMutationGuard>>(new Map());
  const favoriteChainRef = useRef<Map<string, Promise<void>>>(new Map());

  useEffect(() => {
    plazaCacheRef.current = plazaCache;
  }, [plazaCache]);

  useEffect(() => {
    localFavoritesRef.current = localFavorites;
  }, [localFavorites]);

  // Home Hero & Pulse State
  const [siteVisits, setSiteVisits] = useState<number>();
  const [sponsors, setSponsors] = useState<readonly ResolvedSponsorEntry[]>(() => readCachedLiveSponsors() ?? RESOLVED_SPONSOR_ENTRIES);
  const [heroSequenceManual, setHeroSequenceManual] = useState<CompSequenceId | null>(null);

  // Ban & Plaza Filter state
  const [banState, setBanState] = useState<BanPickState>(() => {
    // 手机切去游戏再回来，标签页可能被系统回收；同一标签页内保留本局禁选
    try {
      const saved = JSON.parse(sessionStorage.getItem('ws-ban') || 'null') as BanPickState | null;
      if (saved && Array.isArray(saved.bannedCovenants) && Array.isArray(saved.bannedOperators)) return { ...saved, confirmed: Boolean(saved.confirmed) };
    } catch { /* 隐私模式或旧数据 */ }
    return { bannedCovenants: [], bannedOperators: [], confirmed: false };
  });
  useEffect(() => {
    try { sessionStorage.setItem('ws-ban', JSON.stringify(banState)); } catch { /* 隐私模式 */ }
  }, [banState]);
  const [banPanelOpen, setBanPanelOpen] = useState(false);
  const [opBanModalOpen, setOpBanModalOpen] = useState(false);
  const [opBanQuery, setOpBanQuery] = useState('');
  const [opBanScope, setOpBanScope] = useState<'banned' | 'secondary' | 'all'>('all');
  const [opBanTier, setOpBanTier] = useState<number>(0);
  const [sequence, setSequence] = useState<CompSequenceId>(CURRENT_SEQUENCE_ID);
  const [sourceFilter, setSourceFilter] = useState<CompSourceFilterState>(INITIAL_PLAZA_SOURCE_FILTER);
  const [coreCovFilter, setCoreCovFilter] = useState<string>(() =>
    route.view === 'plaza' ? parsePlazaFilterQuery(window.location.search).covenant : '',
  );
  const [difficulty, setDifficulty] = useState('全部');
  const [sortMode, setSortMode] = useState<CompSortMode>('likes');
  const [searchQuery, setSearchQuery] = useState(() =>
    route.view === 'plaza' ? parsePlazaFilterQuery(window.location.search).query : '',
  );
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [visibleCompCount, setVisibleCompCount] = useState(PLAZA_BATCH_SIZE);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  // Detail & Wiki state
  const [currentRound, setCurrentRound] = useState(1);
  const [wikiMapId, setWikiMapId] = useState<string>('bf-01');
  const [wikiStageMode, setWikiStageMode] = useState<'道中' | 'Boss战'>('道中');
  const [wikiPlacement, setWikiPlacement] = useState<OperatorPlacement | null>(null);

  // Modals
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [shareText, setShareText] = useState('');
  const [shareError, setShareError] = useState('');
  const [shareDuplicateId, setShareDuplicateId] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareExportModal, setShareExportModal] = useState<{
    code: string;
    mode: 'short' | 'offline';
    message: string;
  } | null>(null);
  const [shareExportHint, setShareExportHint] = useState('');
  const shareExportTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [toast, setToast] = useState('');
  const [workshopEditReq, setWorkshopEditReq] = useState<{
    lineupId?: string;
    useDefaultTemplate?: boolean;
    nonce: number;
  } | null>(null);
  const [directLoadedComp, setDirectLoadedComp] = useState<PlazaCompRecord | null>(null);


  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.motion = motionEnabled ? 'on' : 'off';
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, motionEnabled ? 'on' : 'off');
    } catch {
      // ignore storage errors
    }
  }, [motionEnabled]);

  const toggleMotion = useCallback(() => {
    setMotionEnabled(prev => {
      const next = !prev;
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.motion = next ? 'on' : 'off';
      }
      return next;
    });
  }, []);

  // 记录列表滚动位置，返回时还原；同时控制「回到顶部」
  useEffect(() => {
    let rafId: number | null = null;
    const update = () => {
      rafId = null;
      if (routeRef.current.view === 'plaza' && !restorePlazaScrollRef.current) {
        plazaScrollYRef.current = window.scrollY;
      }
      setShowBackTop(window.scrollY > 900);
    };
    const onScroll = () => {
      if (rafId === null) rafId = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
    };
  }, [route.view]);

  // 鸣谢名单与访问量；本地预览不上报访问，避免污染线上计数
  useEffect(() => {
    const controller = new AbortController();
    void fetchLiveSponsors({ signal: controller.signal }).then(result => {
      if (!result || controller.signal.aborted) return;
      if (result.siteVisits !== undefined) {
        if (/^(localhost|127\.|\[::1\])/.test(window.location.hostname)) setSiteVisits(result.siteVisits);
        else void reportSiteVisit(result.apiBase, result.siteVisits, setSiteVisits);
      }
      if (result.entries.length > 0) setSponsors(result.entries);
    });
    return () => controller.abort();
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 2800);
  }, []);

  const navTokenRef = useRef(0);
  /** 换页：先等分包（最多 700ms），再用 View Transition 切镜头，不支持时直接切。 */
  const commitRoute = useCallback((nextRoute: PlazaRoute, prevRoute: PlazaRoute, beforeRender?: () => void) => {
    const token = ++navTokenRef.current;
    const sameView = nextRoute.view === prevRoute.view;
    const animate = !sameView
      && document.documentElement.dataset.motion !== 'off'
      && typeof document.startViewTransition === 'function';
    const render = () => {
      beforeRender?.();
      flushSync(() => setRoute(nextRoute));
    };
    const focusHeading = () => {
      if (sameView || navTokenRef.current !== token) return;
      const heading = [...document.querySelectorAll<HTMLElement>('[data-view-heading]')].find(isShown);
      heading?.focus({ preventScroll: true });
    };
    const go = () => {
      if (navTokenRef.current !== token) return;
      if (!animate) {
        render();
        focusHeading();
        return;
      }
      // 列表里的缩略图与详情主视觉是同一张画，用同一个转场名连起来
      const leaving = nextRoute.view === 'comp' ? findFrame(nextRoute.compId) : null;
      if (leaving) leaving.style.viewTransitionName = 'kv';
      let entering: HTMLElement | null = null;
      document.documentElement.dataset.cut = leaving ? 'open' : prevRoute.view === 'comp' ? 'back' : 'cut';
      const vt = document.startViewTransition(() => {
        render();
        if (leaving) leaving.style.viewTransitionName = '';
        if (prevRoute.view === 'comp') {
          entering = findFrame(prevRoute.compId);
          if (entering) entering.style.viewTransitionName = 'kv';
        }
      });
      vt.ready.catch(() => {});
      void vt.finished.catch(() => {}).then(() => {
        if (entering) entering.style.viewTransitionName = '';
        if (navTokenRef.current === token) delete document.documentElement.dataset.cut;
        focusHeading();
      });
    };
    const chunk = sameView ? null : preloadView(nextRoute.view);
    if (chunk) void Promise.race([chunk, new Promise(r => window.setTimeout(r, 700))]).then(go);
    else go();
  }, []);

  const navigate = useCallback((
    nextPath: string,
    options?: { restoreScroll?: boolean; resetScroll?: boolean; scrollToId?: string },
  ) => {
    const prevRoute = routeRef.current;
    if (prevRoute.view === 'plaza') plazaScrollYRef.current = window.scrollY;
    window.history.pushState({}, '', nextPath);
    const nextRoute = parsePlazaRoute(new URL(nextPath, window.location.origin));
    routeRef.current = nextRoute;
    let toTop = true;
    restorePlazaScrollRef.current = false;
    if (nextRoute.view === 'plaza') {
      if (options?.resetScroll || prevRoute.view === 'plaza') {
        plazaScrollYRef.current = 0;
      } else if (options?.restoreScroll || prevRoute.view === 'comp') {
        restorePlazaScrollRef.current = true;
        toTop = false;
      }
    }
    commitRoute(nextRoute, prevRoute, () => {
      if (toTop) window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    });
  }, [commitRoute]);

  useLayoutEffect(() => {
    if (route.view !== 'plaza' || !restorePlazaScrollRef.current) return;
    const targetY = plazaScrollYRef.current;
    window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
    const rafId = window.requestAnimationFrame(() => {
      if (routeRef.current.view === 'plaza' && Math.abs(window.scrollY - targetY) > 2) {
        window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
      }
      restorePlazaScrollRef.current = false;
    });
    return () => {
      window.cancelAnimationFrame(rafId);
      restorePlazaScrollRef.current = false;
    };
  }, [route.view]);

  useEffect(() => {
    const onPop = () => {
      const prevRoute = routeRef.current;
      const prevView = prevRoute.view;
      const nextRoute = parsePlazaRoute(window.location);
      routeRef.current = nextRoute;
      if (nextRoute.view === 'plaza') {
        const parsedQuery = parsePlazaFilterQuery(window.location.search);
        if (parsedQuery.covenant || parsedQuery.query) {
          setCoreCovFilter(parsedQuery.covenant);
          setSearchQuery(parsedQuery.query);
          setDifficulty('全部');
        }
      }
      if (nextRoute.view === 'plaza' && prevView === 'comp') {
        restorePlazaScrollRef.current = true;
      } else if (nextRoute.view !== 'plaza') {
        restorePlazaScrollRef.current = false;
      }
      commitRoute(nextRoute, prevRoute);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [commitRoute]);

  const applySyncedPlazaCache = useCallback((
    synced: PlazaCacheState,
    syncMod: typeof import('../shared/plazaSyncStore'),
    syncStartedAt: number,
  ) => {
    const { cache, patched } = reconcileSyncedCacheWithFavoriteGuards(
      synced,
      favoriteGuardRef.current,
      syncStartedAt,
    );
    plazaCacheRef.current = cache;
    setPlazaCache(cache);
    if (patched) {
      void syncMod.saveCachedPlazaState(cache);
    }
  }, []);

  const refreshPlaza = useCallback(async (forceFull = false, tokenOverride?: string | null) => {
    const account = plazaAccountSeq.current;
    const token = tokenOverride !== undefined ? tokenOverride : plazaSession?.token;
    setSyncing(true);
    try {
      const syncMod = plazaSyncModRef.current ?? await loadPlazaSyncStoreModule();
      if (account !== plazaAccountSeq.current) return;
      setPlazaSyncMod(prev => prev ?? syncMod);
      const syncStartedAt = Date.now();
      const next = await syncMod.syncPlazaCacheIncremental({ token, forceFull });
      if (account !== plazaAccountSeq.current) return;
      applySyncedPlazaCache(next, syncMod, syncStartedAt);
      setSyncError(null);
      setSyncAlertDismissed(false);
    } catch (err) {
      if (account !== plazaAccountSeq.current) return;
      setSyncError(err instanceof Error && err.message ? err.message : '无法连接社区服务器，请检查网络或稍后重试');
      setSyncAlertDismissed(false);
    } finally {
      if (account === plazaAccountSeq.current) setSyncing(false);
    }
  }, [applySyncedPlazaCache, plazaSession?.token]);

  const handlePlazaSessionChange = useCallback((next: PlazaSession | null) => {
    plazaAccountSeq.current++;
    favoriteGuardRef.current.clear();
    favoriteChainRef.current.clear();
    const cache = { ...plazaCacheRef.current, likedIds: [], favoritedIds: [] };
    plazaCacheRef.current = cache;
    setPlazaCache(cache);
    setPlazaSession(next);
    void refreshPlaza(true, next?.token ?? null);
  }, [refreshPlaza]);
  const activityCenter = useActivityCenter(plazaSession, handlePlazaSessionChange);
  const announcements = useAnnouncementCenter('all', activityCenter);

  useEffect(() => {
    let cancelled = false;
    void loadPlazaSyncStoreModule().then(syncMod => {
      if (cancelled) return;
      setPlazaSyncMod(() => syncMod);
      const cacheLoadStartedAt = Date.now();
      void syncMod.loadCachedPlazaState().then(cached => {
        if (cancelled || plazaAccountSeq.current !== 0) return;
        applySyncedPlazaCache(cached, syncMod, cacheLoadStartedAt);
        void refreshPlaza(false, loadStoredPlazaSession()?.token ?? null);
      });
    }).catch(() => {});
    const stored = loadStoredPlazaSession();
    if (stored?.token) {
      void fetchMe(stored.token).then(user => {
        if (cancelled || loadStoredPlazaSession()?.token !== stored.token) return;
        const next: PlazaSession = { ...stored, user };
        saveStoredPlazaSession(next);
        setPlazaSession(next);
      }).catch(err => {
        if (!cancelled && loadStoredPlazaSession()?.token === stored.token && err instanceof PlazaApiError && err.status === 401) {
          saveStoredPlazaSession(null);
          handlePlazaSessionChange(null);
        }
      });
    }
    return () => { cancelled = true; };
  }, []);

  const hasCommunityCacheItems = useMemo(
    () => Object.values(plazaCache.itemsById).some(item => item.sourceKind !== 'builtin'),
    [plazaCache.itemsById],
  );

  useEffect(() => {
    if (
      route.view === 'plaza'
      || route.view === 'meta'
      || route.view === 'comp'
      || route.view === 'workshop'
      || route.view === 'wiki'
      || opBanModalOpen
      || savedLocalLineups.length > 0
      || directLoadedComp !== null
      || hasCommunityCacheItems
    ) {
      void ensureCatalogAndWorkshop().catch(() => {});
    }
  }, [directLoadedComp, ensureCatalogAndWorkshop, hasCommunityCacheItems, opBanModalOpen, route.view, savedLocalLineups.length]);

  const { plazaGuides, plazaMapPositions, builtinStatsById } = useMemo(() => {
    if (plazaSyncMod && seasonCatalog) {
      return plazaSyncMod.buildPlazaGuidesAndMaps(plazaCache, seasonCatalog);
    }
    const stats: Record<string, { likeCount: number; commentCount: number; favoriteCount: number; updatedAt: string }> = {};
    for (const record of Object.values(plazaCache.itemsById)) {
      if (record.sourceKind === 'builtin') {
        stats[record.id] = {
          likeCount: record.likeCount,
          commentCount: record.commentCount,
          favoriteCount: record.favoriteCount,
          updatedAt: record.updatedAt,
        };
      }
    }
    return {
      plazaGuides: [] as MetaCompGuide[],
      plazaMapPositions: {} as Record<string, Record<string, WorkshopFormation[]>>,
      builtinStatsById: stats,
    };
  }, [plazaCache, plazaSyncMod, seasonCatalog]);
  const localGuides = useMemo(
    () => (workshopModelMod && seasonCatalog
      ? savedLocalLineups.map(l => workshopModelMod.workshopLineupToMetaCompGuide(l, seasonCatalog))
      : []),
    [savedLocalLineups, seasonCatalog, workshopModelMod],
  );
  const enrichedBuiltins = useMemo(
    () => META_COMPS.map(c => {
      const s = builtinStatsById[c.id];
      return s ? { ...c, likeCount: s.likeCount, commentCount: s.commentCount, favoriteCount: s.favoriteCount } : c;
    }),
    [builtinStatsById],
  );

  const allComps = useMemo(() => {
    const base = [...localGuides, ...plazaGuides, ...enrichedBuiltins].map(cleanCompCardText);
    if (directLoadedComp && workshopModelMod && seasonCatalog && !base.some(c => c.id === directLoadedComp.id)) {
      const converted = workshopModelMod.workshopLineupToMetaCompGuide(directLoadedComp.lineup, seasonCatalog);
      return [cleanCompCardText({
        ...converted,
        id: directLoadedComp.id,
        cloudCompId: directLoadedComp.id,
        sourceKind: directLoadedComp.sourceKind,
        authorNickname: directLoadedComp.authorNickname,
        likeCount: directLoadedComp.likeCount,
        commentCount: directLoadedComp.commentCount,
        favoriteCount: directLoadedComp.favoriteCount,
        updatedAt: directLoadedComp.updatedAt,
      }), ...base];
    }
    return base;
  }, [directLoadedComp, enrichedBuiltins, localGuides, plazaGuides, seasonCatalog, workshopModelMod]);

  const allMapPositions = useMemo<Record<string, Record<string, WorkshopFormation[]>>>(() => ({
    ...plazaMapPositions,
    ...Object.fromEntries(savedLocalLineups.map(l => [l.id.startsWith('workshop-') ? l.id : `workshop-${l.id}`, l.mapPositions])),
    ...(directLoadedComp?.lineup.mapPositions ? { [directLoadedComp.id]: directLoadedComp.lineup.mapPositions } : {}),
  }), [directLoadedComp, plazaMapPositions, savedLocalLineups]);

  useEffect(() => {
    if (route.view !== 'comp') return;
    if (allComps.some(c => c.id === route.compId)) return;
    let cancelled = false;
    void fetchPlazaCompDetail(route.compId, plazaSession?.token).then(res => {
      if (!cancelled) setDirectLoadedComp(res.item);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [allComps, plazaSession?.token, route]);

  const mergedFavorites = useMemo(
    () => new Set(plazaSession ? [...localFavorites, ...plazaCache.favoritedIds] : localFavorites),
    [localFavorites, plazaCache.favoritedIds, plazaSession],
  );
  const likedSet = useMemo(() => new Set(plazaCache.likedIds), [plazaCache.likedIds]);

  const totalBanCount = banState.bannedCovenants.length + banState.bannedOperators.length;
  const prevBanCountRef = useRef(totalBanCount);
  useEffect(() => {
    const prev = prevBanCountRef.current;
    prevBanCountRef.current = totalBanCount;
    if (prev === 0 && totalBanCount > 0) {
      setSortMode('fit');
    }
  }, [totalBanCount]);
  const classifiedBannedOps = useMemo(
    () => classifyBannedOperators(banState.bannedOperators, banState.bannedCovenants),
    [banState.bannedOperators, banState.bannedCovenants],
  );
  const bannedOpNormSet = useMemo(
    () => new Set(banState.bannedOperators.map(normalizeBanOperatorName).filter(Boolean)),
    [banState.bannedOperators],
  );
  const plazaBanOperators = useMemo(() => {
    const byName = seasonCatalog?.operatorByName;
    if (!byName) return VISIBLE_BAN_OPERATORS;
    const enriched = VISIBLE_BAN_OPERATORS.map(op => {
      if (op.tier > 0 && op.charId) return op;
      const meta = byName.get(op.name) ?? byName.get(normalizeBanOperatorName(op.name));
      if (!meta) return op;
      return {
        ...op,
        charId: op.charId || meta.charId || '',
        tier: op.tier > 0 ? op.tier : meta.tier,
      };
    });
    enriched.sort((a, b) => (a.tier || 99) - (b.tier || 99) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
    return enriched;
  }, [seasonCatalog]);
  const hasOpTierMeta = useMemo(() => plazaBanOperators.some(op => op.tier > 0), [plazaBanOperators]);
  const pureSecondaryOpCount = useMemo(
    () => plazaBanOperators.filter(op => op.isPureSecondary).length,
    [plazaBanOperators],
  );
  const filteredModalBanOps = useMemo(() => {
    const q = opBanQuery.trim();
    return plazaBanOperators.filter(op => {
      if (opBanScope === 'banned' && !bannedOpNormSet.has(normalizeBanOperatorName(op.name))) return false;
      if (opBanScope === 'secondary' && !op.isPureSecondary) return false;
      if (opBanTier > 0 && op.tier !== opBanTier) return false;
      if (q && !matchesOperatorQuery(op.searchIndex, q)) return false;
      return true;
    });
  }, [plazaBanOperators, opBanQuery, opBanScope, opBanTier, bannedOpNormSet]);

  const evaluations = useMemo(() => rankCompsByBanState(allComps, banState), [allComps, banState]);

  const sequenceCounts = useMemo(() => {
    let seq1 = 0;
    let seq0 = 0;
    for (const ev of evaluations) {
      if (resolveCompSequence(ev.comp.seasonId) === 'seq1') seq1++;
      else seq0++;
    }
    return { seq1, seq0 };
  }, [evaluations]);

  const activeHomeSequence: CompSequenceId = heroSequenceManual ?? CURRENT_SEQUENCE_ID;

  const homeSeqEvaluations = useMemo(
    () => evaluations.filter(ev => resolveCompSequence(ev.comp.seasonId) === activeHomeSequence),
    [activeHomeSequence, evaluations],
  );

  const plazaSeqEvaluations = useMemo(
    () => evaluations.filter(ev => resolveCompSequence(ev.comp.seasonId) === sequence),
    [evaluations, sequence],
  );

  const plazaSourceCounts = useMemo(() => {
    let local = 0;
    let online = 0;
    let favorite = 0;
    for (const ev of plazaSeqEvaluations) {
      const kind = resolveCompSourceKind(ev.comp);
      if (kind === 'plaza') online++;
      else local++;
      if (mergedFavorites.has(ev.comp.id)) favorite++;
    }
    return { all: plazaSeqEvaluations.length, local, online, favorite };
  }, [mergedFavorites, plazaSeqEvaluations]);

  const coreCovCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const cov of ALL_CORE_COVENANT_NAMES) {
      counts.set(cov, plazaSeqEvaluations.filter(ev => ev.comp.covenants.some(c => c.includes(cov))).length);
    }
    return counts;
  }, [plazaSeqEvaluations]);

  const filtered = useMemo(() => {
    const base = filterAndSortEvaluations(evaluations, {
      sequence,
      difficulty,
      sourceFilter,
      sortMode,
      searchQuery: deferredSearchQuery,
      favoriteIds: mergedFavorites,
    });
    if (!coreCovFilter) return base;
    return base.filter(ev => ev.comp.covenants.some(c => c.includes(coreCovFilter)));
  }, [
    coreCovFilter,
    deferredSearchQuery,
    difficulty,
    evaluations,
    mergedFavorites,
    sequence,
    sortMode,
    sourceFilter,
  ]);

  useEffect(() => {
    setVisibleCompCount(PLAZA_BATCH_SIZE);
  }, [banState, coreCovFilter, deferredSearchQuery, difficulty, sequence, sortMode, sourceFilter]);

  const visibleFiltered = useMemo(
    () => filtered.slice(0, visibleCompCount),
    [filtered, visibleCompCount],
  );
  const hasMoreComps = visibleCompCount < filtered.length;

  useEffect(() => {
    if (route.view !== 'plaza' || !hasMoreComps) return;
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setVisibleCompCount(prev => Math.min(filtered.length, prev + PLAZA_BATCH_SIZE));
        }
      },
      { rootMargin: '320px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filtered.length, hasMoreComps, route.view]);

  const homeQuickPicks = useMemo(() => homeSeqEvaluations.slice(0, 3), [homeSeqEvaluations]);

  const handleCommentCountChange = useCallback((id: string, count: number) => {
    void (plazaSyncMod ? Promise.resolve(plazaSyncMod) : loadPlazaSyncStoreModule()).then(syncMod => {
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaCommentCount(prev, id, count);
        if (next !== prev) void syncMod.saveCachedPlazaState(next);
        return next;
      });
    }).catch(() => {});
  }, [plazaSyncMod]);

  const handleRequireAuth = useCallback((hint?: string) => {
    setAuthModal({ open: true, hint });
  }, []);

  const handleToggleBan = useCallback((name: string) => {
    setBanState(prev => ({
      ...prev,
      confirmed: false,
      bannedCovenants: prev.bannedCovenants.includes(name)
        ? prev.bannedCovenants.filter(x => x !== name)
        : [...prev.bannedCovenants, name],
    }));
  }, []);

  const handleToggleBanOperator = useCallback((name: string) => {
    const key = normalizeBanOperatorName(name);
    if (!key) return;
    setBanState(prev => {
      const exists = prev.bannedOperators.some(x => normalizeBanOperatorName(x) === key);
      return {
        ...prev,
        confirmed: false,
        bannedOperators: exists
          ? prev.bannedOperators.filter(x => normalizeBanOperatorName(x) !== key)
          : [...prev.bannedOperators, name],
      };
    });
  }, []);

  const handleClearBannedOperators = useCallback(() => {
    setBanState(prev => ({ ...prev, bannedOperators: [], confirmed: false }));
  }, []);

  const handleToggleFavorite = useCallback((compId: string) => {
    const account = plazaAccountSeq.current;
    const prevLocal = localFavoritesRef.current;
    const prevCache = plazaCacheRef.current;
    const prevLocalHas = prevLocal.includes(compId);
    const token = plazaSession?.token;
    const prevCloudHas = Boolean(token && prevCache.favoritedIds.includes(compId));
    const desiredActive = !(prevLocalHas || prevCloudHas);
    const prevFavoriteCount = prevCache.itemsById[compId]?.favoriteCount;

    const nextLocal = saveFavoriteCompIds(setLocalFavoriteInList(prevLocal, compId, desiredActive));
    localFavoritesRef.current = nextLocal;
    setLocalFavorites(nextLocal);

    if (!token || compId.startsWith('workshop-')) return;

    const optimisticCache = applyOptimisticFavoriteCache(prevCache, compId, desiredActive);
    plazaCacheRef.current = optimisticCache;
    setPlazaCache(prev => {
      const next = applyOptimisticFavoriteCache(prev, compId, desiredActive);
      plazaCacheRef.current = next;
      return next;
    });

    const reqSeq = ++favoriteSeqRef.current;
    if (prevCloudHas === desiredActive) {
      favoriteGuardRef.current.set(compId, {
        desired: desiredActive,
        seq: reqSeq,
        inFlight: false,
        mutatedAt: Date.now(),
        favoriteCount: prevFavoriteCount,
      });
      return;
    }

    const optimisticFavoriteCount = optimisticCache.itemsById[compId]?.favoriteCount;
    favoriteGuardRef.current.set(compId, {
      desired: desiredActive,
      seq: reqSeq,
      inFlight: true,
      mutatedAt: Date.now(),
      favoriteCount: optimisticFavoriteCount,
    });

    const prevChain = favoriteChainRef.current.get(compId) ?? Promise.resolve();
    const nextChain = prevChain.catch(() => {}).then(async () => {
      if (favoriteGuardRef.current.get(compId)?.seq !== reqSeq) return;
      try {
        const res = await callVotePlazaComp(token, compId, 'favorite', desiredActive);
        const syncMod = plazaSyncMod ?? await loadPlazaSyncStoreModule();
        setPlazaSyncMod(prev => prev ?? syncMod);
        if (favoriteGuardRef.current.get(compId)?.seq !== reqSeq) return;

        const syncedLocal = saveFavoriteCompIds(
          setLocalFavoriteInList(localFavoritesRef.current, compId, res.active),
        );
        localFavoritesRef.current = syncedLocal;
        setLocalFavorites(syncedLocal);

        setPlazaCache(prev => {
          const next = syncMod.applyLocalPlazaVotePatch(prev, compId, {
            kind: 'favorite',
            active: res.active,
            likeCount: res.likeCount,
            favoriteCount: res.favoriteCount,
          });
          plazaCacheRef.current = next;
          void syncMod.saveCachedPlazaState(next);
          return next;
        });
        setDirectLoadedComp(prev =>
          prev && prev.id === compId
            ? { ...prev, likeCount: res.likeCount, favoriteCount: res.favoriteCount }
            : prev,
        );
        favoriteGuardRef.current.set(compId, {
          desired: res.active,
          seq: reqSeq,
          inFlight: false,
          mutatedAt: Date.now(),
          likeCount: res.likeCount,
          favoriteCount: res.favoriteCount,
        });
      } catch (err) {
        if (favoriteGuardRef.current.get(compId)?.seq !== reqSeq) return;
        favoriteGuardRef.current.delete(compId);

        const rolledBackLocal = saveFavoriteCompIds(
          setLocalFavoriteInList(localFavoritesRef.current, compId, prevLocalHas),
        );
        localFavoritesRef.current = rolledBackLocal;
        setLocalFavorites(rolledBackLocal);

        const syncMod = plazaSyncMod ?? await loadPlazaSyncStoreModule().catch(() => null);
        if (account !== plazaAccountSeq.current) return;
        if (syncMod) {
          setPlazaSyncMod(prev => prev ?? syncMod);
        }
        setPlazaCache(prev => {
          const restored = restoreFavoriteCacheSnapshot(prev, compId, prevCloudHas, prevFavoriteCount);
          plazaCacheRef.current = restored;
          if (syncMod) {
            void syncMod.saveCachedPlazaState(restored);
          }
          return restored;
        });

        if (err instanceof PlazaApiError && err.status === 401) {
          saveStoredPlazaSession(null);
          handlePlazaSessionChange(null);
          notify('登录状态已过期，请重新登录后同步收藏');
        } else {
          notify(err instanceof Error && err.message ? `收藏同步失败：${err.message}` : '收藏操作失败，请检查网络后重试');
        }
      }
    }).finally(() => {
      if (favoriteChainRef.current.get(compId) === nextChain) {
        favoriteChainRef.current.delete(compId);
      }
    });
    favoriteChainRef.current.set(compId, nextChain);
  }, [handlePlazaSessionChange, notify, plazaSession?.token, plazaSyncMod]);

  const handleToggleLike = useCallback((compId: string) => {
    if (!plazaSession?.token) {
      setAuthModal({ open: true, hint: '登录社区账号后即可为阵容点赞' });
      return;
    }
    if (compId.startsWith('workshop-')) return;
    const account = plazaAccountSeq.current;
    const desiredActive = !plazaCacheRef.current.likedIds.includes(compId);
    void callVotePlazaComp(plazaSession.token, compId, 'upvote', desiredActive).then(async res => {
      const syncMod = plazaSyncMod ?? await loadPlazaSyncStoreModule();
      if (account !== plazaAccountSeq.current) return;
      setPlazaSyncMod(prev => prev ?? syncMod);
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaVotePatch(prev, compId, {
          kind: 'upvote',
          active: res.active,
          likeCount: res.likeCount,
          favoriteCount: res.favoriteCount,
        });
        plazaCacheRef.current = next;
        void syncMod.saveCachedPlazaState(next);
        return next;
      });
      setDirectLoadedComp(prev =>
        prev && prev.id === compId
          ? { ...prev, likeCount: res.likeCount, favoriteCount: res.favoriteCount }
          : prev,
      );
    }).catch(err => {
      if (account !== plazaAccountSeq.current) return;
      if (err instanceof PlazaApiError && err.status === 401) {
        saveStoredPlazaSession(null);
        handlePlazaSessionChange(null);
        notify('登录状态已过期，请重新登录后再点赞');
      } else {
        notify(err instanceof Error && err.message ? `点赞失败：${err.message}` : '点赞操作失败，请检查网络后重试');
      }
    });
  }, [handlePlazaSessionChange, notify, plazaSession?.token, plazaSyncMod]);

  const closeShareExportModal = useCallback(() => {
    setShareExportModal(null);
    setShareExportHint('');
  }, []);

  const handleSelectAllShareExport = useCallback(() => {
    const el = shareExportTextareaRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
    el.setSelectionRange(0, el.value.length);
    setShareExportHint('已全选分享码，请按 Ctrl+C（Mac 按 ⌘+C）或长按复制');
  }, []);

  useEffect(() => {
    if (!shareExportModal) return;
    const syncAndSelectAll = () => {
      const el = shareExportTextareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      const nextHeight = Math.min(Math.max(el.scrollHeight + 4, 136), 280);
      el.style.height = `${nextHeight}px`;
      el.focus({ preventScroll: true });
      el.select();
      el.setSelectionRange(0, el.value.length);
    };
    syncAndSelectAll();
    const raf = window.requestAnimationFrame(syncAndSelectAll);
    return () => window.cancelAnimationFrame(raf);
  }, [shareExportModal]);

  const handleCopyShareCode = useCallback(async (comp: MetaCompGuide) => {
    let shareResult: { code: string; mode: 'short' | 'offline'; message: string };
    try {
      const [{ catalog, workshopModel }, shareMod] = await Promise.all([
        ensureCatalogAndWorkshop(),
        loadLineupShareCodeModule(),
      ]);
      const lineup = workshopModel.metaCompGuideToWorkshopLineup(comp, catalog, {
        targetSeasonId: comp.seasonId || (resolveCompSequence(comp.seasonId) === 'seq0' ? 'seq0' : undefined),
      });
      shareResult = await shareMod.createPreferredShareCode(lineup);
    } catch {
      notify('生成分享码失败，请稍后重试');
      return;
    }
    const copied = await copyTextWithFallback(shareResult.message);
    if (copied) {
      notify(
        shareResult.mode === 'short'
          ? `已复制 13 字短分享码 ${shareResult.code}，可直接发群聊或导入客户端`
          : '已复制 PRTS1 离线分享码，可直接导入客户端',
      );
      return;
    }
    setShareExportHint('');
    setShareExportModal(shareResult);
  }, [ensureCatalogAndWorkshop, notify]);

  const handleDeleteLocalLineup = useCallback((compId: string) => {
    const bareId = compId.replace(/^workshop-/, '');
    const current = loadSavedWorkshopLineups();
    const target = current.find(
      item => item.id === compId || item.id === bareId || `workshop-${item.id}` === compId,
    );
    if (!target) return;
    if (deleteSavedWorkshopLineup(target.id)) {
      setSavedLocalLineups(loadSavedWorkshopLineups());
      notify(`已删除本地阵容「${target.title || '未命名阵容'}」`);
    }
  }, [notify]);

  const handleSelectComp = useCallback((compId: string) => {
    setCurrentRound(1);
    navigate(`/comp/${encodeURIComponent(compId)}`);
  }, [navigate]);

  const handleEditLocalDraft = useCallback((compId: string) => {
    const normalizedId = compId.startsWith('workshop-') ? compId : `workshop-${compId}`;
    setWorkshopEditReq(prev => ({ lineupId: normalizedId, nonce: (prev?.nonce ?? 0) + 1 }));
    navigate(`/workshop?edit=${encodeURIComponent(normalizedId)}`);
  }, [navigate]);

  const handleCloneToWorkshop = useCallback(async (comp: MetaCompGuide) => {
    const { catalog, workshopModel } = await ensureCatalogAndWorkshop();
    const cloned = workshopModel.metaCompGuideToWorkshopLineup(comp, catalog, { targetSeasonId: CURRENT_SEASON_ID });
    cloned.title = `${comp.title} · 复刻`;
    delete cloned.cloudCompId;
    upsertSavedWorkshopLineup(cloned);
    setSavedLocalLineups(loadSavedWorkshopLineups());
    const nextId = cloned.id.startsWith('workshop-') ? cloned.id : `workshop-${cloned.id}`;
    setWorkshopEditReq(prev => ({ lineupId: nextId, nonce: (prev?.nonce ?? 0) + 1 }));
    navigate(`/workshop?edit=${encodeURIComponent(nextId)}`);
  }, [ensureCatalogAndWorkshop, navigate]);

  const handleOpenWorkshopWithDefaultTemplate = useCallback(() => {
    setWorkshopEditReq(prev => ({ useDefaultTemplate: true, nonce: (prev?.nonce ?? 0) + 1 }));
    navigate('/workshop');
  }, [navigate]);

  const closeImportDialog = useCallback(() => {
    setImportOpen(false);
    setShareText('');
    setShareError('');
    setShareDuplicateId(null);
  }, []);

  const handleImportShareSubmit = async () => {
    const rawInput = shareText.trim();
    if (!rawInput || shareBusy) return;
    const invalidShareMsg = '无法识别该分享码：请粘贴完整的 PRTS# 短码、PRTS1- 离线分享码或导出的阵容 JSON 数据';
    setShareBusy(true);
    setShareError('');
    setShareDuplicateId(null);
    try {
      let parsed: WorkshopLineup;
      if (isShareCodeInputLite(rawInput)) {
        const [{ catalog }, shareMod] = await Promise.all([
          ensureCatalogAndWorkshop(),
          loadLineupShareCodeModule(),
        ]);
        parsed = await shareMod.importLineupFromShareInput(rawInput, catalog.maps.map(m => m.id));
      } else {
        let jsonObj: unknown = null;
        if (rawInput.startsWith('{')) {
          try {
            jsonObj = JSON.parse(rawInput);
          } catch {
            jsonObj = null;
          }
        }
        if (!jsonObj || typeof jsonObj !== 'object' || Array.isArray(jsonObj)) {
          throw new Error(invalidShareMsg);
        }
        parsed = parseImportedWorkshopLineupJson(rawInput);
      }
      const res = importSavedWorkshopLineup((await migrateSingleLineup(parsed)).lineup);
      if (!res.ok) {
        throw new Error('保存到浏览器本地失败');
      }
      const targetId = res.lineup.id.startsWith('workshop-') ? res.lineup.id : `workshop-${res.lineup.id}`;
      if (res.duplicate) {
        setShareDuplicateId(targetId);
        setShareError('该分享码阵容已在本地阵容库中，已避免重复导入');
        setSequence(resolveCompSequence(res.lineup.seasonId));
        setSourceFilter(LOCAL_SOURCE_FILTER);
        return;
      }
      setSavedLocalLineups(loadSavedWorkshopLineups());
      closeImportDialog();
      setSequence(resolveCompSequence(res.lineup.seasonId));
      setSourceFilter(LOCAL_SOURCE_FILTER);
      navigate(`/comp/${encodeURIComponent(targetId)}`);
      notify(`已导入阵容「${res.lineup.title || '未命名阵容'}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setShareError(!msg || /JSON\s*格式/i.test(msg) ? invalidShareMsg : msg);
    } finally {
      setShareBusy(false);
    }
  };

  const handleClickPulseCovenant = useCallback((name: string) => {
    const isCore = (ALL_CORE_COVENANT_NAMES as readonly string[]).includes(name);
    if (isCore) {
      setCoreCovFilter(name);
      setSearchQuery('');
    } else {
      setCoreCovFilter('');
      setSearchQuery(name);
    }
    navigate('/plaza', { resetScroll: true });
  }, [navigate]);

  const handleJumpToPlazaFromMeta = useCallback((target: MetaPlazaJumpTarget) => {
    const covenant = target.covenant?.trim() ?? '';
    const query = target.query?.trim() ?? '';
    setCoreCovFilter(covenant);
    setSearchQuery(query);
    setDifficulty('全部');
    setSourceFilter(sequence === 'seq0' ? LOCAL_SOURCE_FILTER : INITIAL_PLAZA_SOURCE_FILTER);
    const params = new URLSearchParams();
    if (covenant) params.set('covenant', covenant);
    if (query) params.set('q', query);
    const qs = params.toString();
    navigate(qs ? `/plaza?${qs}` : '/plaza', { resetScroll: true });
  }, [navigate, sequence]);

  const activeComp = route.view === 'comp'
    ? allComps.find(c => c.id === route.compId) ?? null
    : null;

  const handleOpenLightboxImage = useCallback((url: string, title: string) => {
    setLightboxImage({ url, title });
  }, []);

  const handleWikiTabChange = useCallback((tab: PactReferenceTab) => {
    navigate(`/wiki?tab=${encodeURIComponent(tab)}`);
  }, [navigate]);

  const handlePlazaCompPublished = useCallback((item: PlazaCompRecord) => {
    const mod = plazaSyncModRef.current;
    void (mod ? Promise.resolve(mod) : loadPlazaSyncStoreModule()).then(syncMod => {
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaCompUpsert(prev, item);
        void syncMod.saveCachedPlazaState(next);
        return next;
      });
    }).catch(() => {});
  }, []);

  const handlePlazaCompDeleted = useCallback((compId: string) => {
    const mod = plazaSyncModRef.current;
    void (mod ? Promise.resolve(mod) : loadPlazaSyncStoreModule()).then(syncMod => {
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaCompDelete(prev, compId);
        void syncMod.saveCachedPlazaState(next);
        return next;
      });
    }).catch(() => {});
  }, []);

  const routeEditLineupId = route.view === 'workshop' ? route.editLineupId : undefined;
  const effectiveWorkshopEditReq = useMemo(
    () => workshopEditReq ?? (routeEditLineupId ? { lineupId: routeEditLineupId, nonce: 0 } : null),
    [workshopEditReq, routeEditLineupId],
  );
  const consumeWorkshopEditRequest = useCallback(() => {
    setWorkshopEditReq(null);
    // 编辑链接只用于首次定位，刷新应恢复最近一次切换后的草稿。
    if (routeRef.current.view !== 'workshop' || !routeRef.current.editLineupId) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('edit');
    window.history.replaceState(window.history.state, '', url);
    setRoute(parsePlazaRoute(url));
  }, []);

  // 刷新时补一次焦点与分包预热，避免首次点击等待
  useEffect(() => {
    const idle = window.setTimeout(() => {
      void preloadView('plaza');
      void preloadView('comp');
    }, 2500);
    return () => window.clearTimeout(idle);
  }, []);

  return {
    isDesktopViewport,
    motionEnabled,
    setMotionEnabled,
    fontScale,
    setFontScale,
    route,
    isViewMounted,
    wikiTab,
    setWikiTab,
    showBackTop,
    seasonCatalog,
    ensureCatalogAndWorkshop,
    plazaSession,
    setPlazaSession,
    authModal,
    setAuthModal,
    downloadOpen,
    setDownloadOpen,
    plazaCache,
    setPlazaCache,
    syncing,
    syncError,
    syncAlertDismissed,
    setSyncAlertDismissed,
    savedLocalLineups,
    setSavedLocalLineups,
    localFavorites,
    setLocalFavorites,
    favoriteGuardRef,
    favoriteChainRef,
    siteVisits,
    sponsors,
    heroSequenceManual,
    setHeroSequenceManual,
    banState,
    setBanState,
    banPanelOpen,
    setBanPanelOpen,
    opBanModalOpen,
    setOpBanModalOpen,
    opBanQuery,
    setOpBanQuery,
    opBanScope,
    setOpBanScope,
    opBanTier,
    setOpBanTier,
    sequence,
    setSequence,
    sourceFilter,
    setSourceFilter,
    coreCovFilter,
    setCoreCovFilter,
    difficulty,
    setDifficulty,
    sortMode,
    setSortMode,
    searchQuery,
    setSearchQuery,
    deferredSearchQuery,
    visibleCompCount,
    setVisibleCompCount,
    loadMoreSentinelRef,
    currentRound,
    setCurrentRound,
    wikiMapId,
    setWikiMapId,
    wikiStageMode,
    setWikiStageMode,
    wikiPlacement,
    setWikiPlacement,
    lightboxImage,
    setLightboxImage,
    importOpen,
    setImportOpen,
    shareText,
    setShareText,
    shareError,
    setShareError,
    shareDuplicateId,
    setShareDuplicateId,
    shareBusy,
    setShareBusy,
    shareExportModal,
    setShareExportModal,
    shareExportHint,
    setShareExportHint,
    shareExportTextareaRef,
    toast,
    workshopEditReq,
    setWorkshopEditReq,
    toggleMotion,
    notify,
    navigate,
    refreshPlaza,
    plazaGuides,
    allComps,
    allMapPositions,
    mergedFavorites,
    likedSet,
    totalBanCount,
    classifiedBannedOps,
    bannedOpNormSet,
    plazaBanOperators,
    hasOpTierMeta,
    pureSecondaryOpCount,
    filteredModalBanOps,
    evaluations,
    sequenceCounts,
    activeHomeSequence,
    homeSeqEvaluations,
    plazaSeqEvaluations,
    plazaSourceCounts,
    coreCovCounts,
    filtered,
    visibleFiltered,
    hasMoreComps,
    homeQuickPicks,
    handleCommentCountChange,
    handleRequireAuth,
    handleToggleBan,
    handleToggleBanOperator,
    handleClearBannedOperators,
    handleToggleFavorite,
    handleToggleLike,
    closeShareExportModal,
    handleSelectAllShareExport,
    handleCopyShareCode,
    handleDeleteLocalLineup,
    handleSelectComp,
    handleEditLocalDraft,
    handleCloneToWorkshop,
    handleOpenWorkshopWithDefaultTemplate,
    closeImportDialog,
    handleImportShareSubmit,
    handleClickPulseCovenant,
    handleJumpToPlazaFromMeta,
    activeComp,
    handleOpenLightboxImage,
    handleWikiTabChange,
    handlePlazaCompPublished,
    handlePlazaCompDeleted,
    effectiveWorkshopEditReq,
    consumeWorkshopEditRequest,
    activityCenter,
    announcements,
    handlePlazaSessionChange,
  };
}

export type PlazaStore = ReturnType<typeof usePlaza>;
