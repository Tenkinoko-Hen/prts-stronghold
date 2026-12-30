// 青逝痕 Tenkinoko 制作
// Pure localStorage helpers for per-match deck-pool wishlist (zero React / portrait / chart imports).
import { soloDrawEvidence, type BattleReport } from './battleReportData';
import { isSoloDeck } from './combatTelemetry';

export type WishlistTargetTier = 'key' | 'track' | 'hold';

export interface PersistedWishlist {
  chars: string[];
  traps: string[];
  modes?: Record<string, WishlistTargetTier>;
}

export const WISHLIST_STORAGE_PREFIX = 'prts:deck-wishlist:v1:';
export const MAX_PERSISTED_WISHLIST_KEYS = 30;
const PRESET_KEY = 'prts:deck-wishlist-preset:v1';
const PRESET_EVENT = 'prts-deck-wishlist-preset-change';
export const MAX_PINNED_WISHES = 30;
export interface PinnedWishlistPreset {
  chars: string[];
  traps: string[];
  autoApply: boolean;
}

function normalizePreset(data: PinnedWishlistPreset): PinnedWishlistPreset | null {
  if (!data || typeof data.autoApply !== 'boolean' || !Array.isArray(data.chars) || !Array.isArray(data.traps)) return null;
  const ids = (items: string[]) => [...new Set(items.filter(id => typeof id === 'string').map(id => id.trim()).filter(Boolean))];
  const chars = ids(data.chars);
  const traps = ids(data.traps);
  const count = chars.length + traps.length;
  return count && count <= MAX_PINNED_WISHES ? { chars, traps, autoApply: data.autoApply } : null;
}

export function readPinnedWishlistPreset(): PinnedWishlistPreset | null {
  try {
    const raw = localStorage.getItem(PRESET_KEY);
    return raw ? normalizePreset(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function storePreset(preset: PinnedWishlistPreset | null): boolean {
  try {
    if (preset) localStorage.setItem(PRESET_KEY, JSON.stringify(preset));
    else localStorage.removeItem(PRESET_KEY);
  } catch {
    return false;
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PRESET_EVENT));
  return true;
}

export function writePinnedWishlistPreset(data: PinnedWishlistPreset): boolean {
  const preset = normalizePreset(data);
  return !!preset && storePreset(preset);
}

export function clearPinnedWishlistPreset(): boolean {
  return storePreset(null);
}

export function subscribePinnedWishlistPreset(listener: (preset: PinnedWishlistPreset | null) => void) {
  const refresh = () => listener(readPinnedWishlistPreset());
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === PRESET_KEY) refresh();
  };
  window.addEventListener(PRESET_EVENT, refresh);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(PRESET_EVENT, refresh);
    window.removeEventListener('storage', onStorage);
  };
}

export function sameWishlist(a: PersistedWishlist, b: PersistedWishlist): boolean {
  return a.chars.length === b.chars.length && a.traps.length === b.traps.length
    && a.chars.every(id => b.chars.includes(id)) && a.traps.every(id => b.traps.includes(id));
}

type WishlistReport = Pick<BattleReport, 'mode' | 'lineups' | 'deckPool' | 'self' | 'bannedCharIds' | 'bannedOperators' | 'bannedCovenants' | 'bannedBonds'>;

export function wishlistInPool(wishes: PersistedWishlist, report: WishlistReport): PersistedWishlist {
  const pool = report.deckPool;
  if (!pool) return { chars: [], traps: [] };
  const solo = isSoloDeck(report.mode, pool);
  const seat = report.self ?? (solo ? 1 : null);
  const banned = new Set([...report.bannedCharIds, ...report.bannedOperators]);
  const drawable = solo && banned.size ? soloDrawEvidence(report)?.open : undefined;
  const disabled = new Set(seat ? report.lineups[seat]?.squad.filter(s => s.isBanned).map(s => s.charId) : []);
  const chars = wishes.chars.filter(id => !disabled.has(id) && pool.operators.some(op => {
    if (op.charId !== id || (op.personalSeat != null && op.personalSeat !== seat)) return false;
    if (op.covenants.length && op.covenants.every(c => report.bannedCovenants.includes(c))) return false;
    if (!banned.has(id) && !banned.has(op.name)) return true;
    // 单人旧档的分组名单可能与本席牌池冲突；多人共享余量不能证明本席可抽。
    return drawable?.has(id) === true;
  }));
  const traps = wishes.traps.filter(id => pool.equips.some(eq => eq.trapId === id
    && (!eq.giveBondId || !report.bannedBonds?.includes(eq.giveBondId))));
  return { chars, traps };
}

const SHOP_TARGETS_KEY = 'prts:shop-targets:v1';
const SHOP_TARGETS_EVENT = 'prts-shop-targets-change';

const wishlistMemoryCache = new Map<string, PersistedWishlist>();
const wishlistChangeListeners = new Set<() => void>();
let wishlistWriteSeq = 0;

function prunePersistedWishlists(keepFullKey: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries: Array<{ key: string; updatedAt: number; idx: number }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(WISHLIST_STORAGE_PREFIX)) continue;
      let updatedAt = 0;
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw) as { updatedAt?: unknown };
          if (typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)) {
            updatedAt = parsed.updatedAt;
          }
        }
      } catch {
        updatedAt = 0;
      }
      entries.push({ key, updatedAt, idx: i });
    }
    if (entries.length <= MAX_PERSISTED_WISHLIST_KEYS) return;
    entries.sort((a, b) => a.updatedAt - b.updatedAt || a.idx - b.idx);
    let excess = entries.length - MAX_PERSISTED_WISHLIST_KEYS;
    for (const item of entries) {
      if (excess <= 0) break;
      if (item.key === keepFullKey) continue;
      localStorage.removeItem(item.key);
      wishlistMemoryCache.delete(item.key.slice(WISHLIST_STORAGE_PREFIX.length));
      excess--;
    }
  } catch {
    // ignore storage errors
  }
}

export function subscribeWishlistChanges(listener: () => void): () => void {
  wishlistChangeListeners.add(listener);
  return () => {
    wishlistChangeListeners.delete(listener);
  };
}

function sanitizeWishlistModes(raw: unknown): Record<string, WishlistTargetTier> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const clean: Record<string, WishlistTargetTier> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = k.trim();
    if (id && (v === 'key' || v === 'track' || v === 'hold')) {
      clean[id] = v;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function buildDeckMatchKey(
  report?: Pick<BattleReport, 'match' | 'mode' | 'bannedCovenants'> | null,
): string {
  return report
    ? `${report.match ?? 'live'}:${report.mode || 'std'}:${report.bannedCovenants.slice().sort().join(',')}`
    : 'none';
}

export function hasPersistedWishlist(matchKey: string): boolean {
  if (!matchKey || matchKey === 'none') return false;
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(WISHLIST_STORAGE_PREFIX + matchKey) !== null;
    }
  } catch {
    // ignore storage errors
  }
  return wishlistMemoryCache.has(matchKey);
}

export function readPersistedWishlist(matchKey: string, forceFresh = false): PersistedWishlist {
  if (!forceFresh) {
    const cached = wishlistMemoryCache.get(matchKey);
    if (cached) return cached;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(WISHLIST_STORAGE_PREFIX + matchKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedWishlist>;
        const modes = sanitizeWishlistModes(parsed.modes);
        const data: PersistedWishlist = {
          chars: Array.isArray(parsed.chars) ? parsed.chars.filter((x): x is string => typeof x === 'string') : [],
          traps: Array.isArray(parsed.traps) ? parsed.traps.filter((x): x is string => typeof x === 'string') : [],
          ...(modes ? { modes } : {}),
        };
        wishlistMemoryCache.set(matchKey, data);
        return data;
      }
    }
  } catch {
    // ignore storage errors
  }
  const empty: PersistedWishlist = { chars: [], traps: [] };
  if (forceFresh) wishlistMemoryCache.set(matchKey, empty);
  return empty;
}

export function writePersistedWishlist(matchKey: string, data: PersistedWishlist): void {
  const modes = sanitizeWishlistModes(data.modes);
  const clean: PersistedWishlist = {
    chars: [...data.chars],
    traps: [...data.traps],
    ...(modes ? { modes } : {}),
  };
  wishlistMemoryCache.delete(matchKey);
  wishlistMemoryCache.set(matchKey, clean);
  while (wishlistMemoryCache.size > MAX_PERSISTED_WISHLIST_KEYS) {
    const oldest = wishlistMemoryCache.keys().next().value;
    if (oldest === undefined || oldest === matchKey) break;
    wishlistMemoryCache.delete(oldest);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const updatedAt = Math.max(Date.now(), ++wishlistWriteSeq);
      const fullKey = WISHLIST_STORAGE_PREFIX + matchKey;
      localStorage.setItem(fullKey, JSON.stringify({ ...clean, updatedAt }));
      prunePersistedWishlists(fullKey);
    }
  } catch {
    // ignore storage quota errors
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new Event(SHOP_TARGETS_EVENT));
    } catch {
      // ignore event dispatch errors in minimal environments
    }
  } else {
    for (const listener of wishlistChangeListeners) {
      try {
        listener();
      } catch {
        // ignore listener errors
      }
    }
  }
}

export function seedWishlistFromShopTargets(
  matchKey: string | undefined | null,
  userState?: { customEntries?: ReadonlyArray<{ id?: string; kind?: string }> },
  report?: WishlistReport,
): PersistedWishlist | null {
  if (!matchKey || matchKey === 'none') return null;
  if (hasPersistedWishlist(matchKey)) return null;

  let entries = userState?.customEntries;
  if (!entries) {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(SHOP_TARGETS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { customEntries?: unknown };
          if (Array.isArray(parsed?.customEntries)) {
            entries = parsed.customEntries as ReadonlyArray<{ id?: string; kind?: string }>;
          }
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  const preset = readPinnedWishlistPreset();
  if (preset?.autoApply && !report?.deckPool) return null;
  const pinned = preset?.autoApply && report ? wishlistInPool(preset, report) : null;
  if (!entries?.length && !pinned) return null;

  const chars = [...new Set([
    ...(entries ?? [])
      .filter(e => e && e.kind === 'operator' && typeof e.id === 'string' && e.id.trim().length > 0)
      .map(e => e.id!.trim()),
    ...(pinned?.chars ?? []),
  ])];
  const traps = [...new Set([
    ...(entries ?? [])
      .filter(e => e && e.kind === 'equip' && typeof e.id === 'string' && e.id.trim().length > 0)
      .map(e => e.id!.trim()),
    ...(pinned?.traps ?? []),
  ])];
  if (!chars.length && !traps.length) return null;

  const seeded: PersistedWishlist = { chars, traps };
  writePersistedWishlist(matchKey, seeded);
  return seeded;
}
