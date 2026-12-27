// 各页面分包。沿用原站的重试与旧资源自愈逻辑。
import { lazyWithRetry } from '../plaza/lazyWithRetry';
import type { PlazaRoute } from '../plaza/plazaRoute';

const loaders = {
  plaza: () => import('./views/Episodes'),
  comp: () => import('./views/Storyboard'),
  workshop: () => import('./views/Desk'),
  wiki: () => import('./views/Settei'),
  meta: () => import('./views/Ratings'),
  board: () => import('./views/Board'),
  docs: () => import('./views/Manual'),
} as const;

const loaded = new Set<string>();

/** 提前取分包；返回的 Promise 不会 reject，失败交给 lazyWithRetry 兜底。 */
export function preloadView(view: PlazaRoute['view']): Promise<unknown> | null {
  if (view === 'home' || loaded.has(view)) return null;
  return loaders[view]().then(() => loaded.add(view), () => undefined);
}

/** 悬停预取；省流或 2G 网络下跳过。 */
export function hintView(view: PlazaRoute['view']): void {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') return;
  void preloadView(view);
}

export const ActivityCenterModal = lazyWithRetry(() => import('./views/Activity'));
export const AnnouncementCenterModal = lazyWithRetry(() => import('./views/Announcements'));
export const Episodes = lazyWithRetry(loaders.plaza);
export const Storyboard = lazyWithRetry(loaders.comp);
export const Desk = lazyWithRetry(loaders.workshop);
export const Settei = lazyWithRetry(loaders.wiki);
export const Ratings = lazyWithRetry(loaders.meta);
export const Board = lazyWithRetry(loaders.board);
export const Manual = lazyWithRetry(loaders.docs);

export const AuthModal = lazyWithRetry(() => import('../components/PlazaAuthModal').then(m => ({ default: m.PlazaAuthModal })));
export const Lightbox = lazyWithRetry(() => import('../components/ImageLightboxModal').then(m => ({ default: m.ImageLightboxModal })));
