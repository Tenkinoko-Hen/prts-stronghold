// 青逝痕 Tenkinoko 制作
import type { ShopGood } from './combatTelemetry';

export type OverlayThemeKey = 'terminal' | 'ursus' | 'closure';
export type ShopSlotOrderMode = 'auto' | 'ltr' | 'rtl';
export type ShopSlotLayoutHint = 'equip-tail' | 'equip-head' | 'pre-aligned' | null;

export interface ShopSlotCounts {
  itemSlots: number;
  charSlots: number;
  totalSlots: number;
}

export interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompanionSlotGeometry {
  avatar: OverlayRect;
  strip: OverlayRect;
}

export interface ResolvedVisualShopGood {
  good: ShopGood;
  visualSlot: number;
}

export interface ResolveVisualShopSlotsResult {
  items: ResolvedVisualShopGood[];
  nextHint: ShopSlotLayoutHint;
}

const THEME_VERTICAL_BOUNDS: Readonly<Record<OverlayThemeKey, readonly [top: number, bottom: number]>> = {
  terminal: [808, 1070],
  ursus: [808, 1070],
  closure: [808, 1070],
};

const FUNNY_MODE_IDS = new Set<string>(['mode_multi_funny', 'mode_single_funny']);

export function clampUiScalePercent(uiScalePercent = 100): number {
  if (!Number.isFinite(uiScalePercent)) return 100;
  return Math.max(90, Math.min(100, uiScalePercent));
}

export function normalizeSlotOrderMode(raw: unknown): ShopSlotOrderMode {
  if (typeof raw !== 'string') return 'auto';
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'ltr'
    || normalized === 'left-to-right'
    || normalized === 'normal'
    || normalized === 'asc'
    || normalized === 'packet'
    || normalized === 'fixed'
  ) {
    return 'ltr';
  }
  if (
    normalized === 'rtl'
    || normalized === 'right-to-left'
    || normalized === 'reverse'
    || normalized === 'reversed'
    || normalized === 'desc'
  ) {
    return 'rtl';
  }
  return 'auto';
}

export function normalizeOverlayTheme(theme?: string | null): OverlayThemeKey {
  if (theme === 'ursus') return 'ursus';
  if (theme === 'closure') return 'closure';
  return 'terminal';
}

/**
 * Returns the active shop shelf slot counts for the given Stronghold mode and shop level.
 * Visual slots are right-aligned across indices 0..5 (firstVisual = 6 - totalSlots).
 */
export function getShopSlotCounts(modeId?: string, shopLevel = 1): ShopSlotCounts {
  const level = Number.isFinite(shopLevel) ? Math.trunc(shopLevel) : 1;
  if (level <= 1) {
    return { itemSlots: 1, charSlots: 3, totalSlots: 4 };
  }
  if (level <= 3) {
    return { itemSlots: 1, charSlots: 4, totalSlots: 5 };
  }
  if (level <= 5) {
    if (modeId && FUNNY_MODE_IDS.has(modeId)) {
      return { itemSlots: 1, charSlots: 4, totalSlots: 5 };
    }
    return { itemSlots: 1, charSlots: 5, totalSlots: 6 };
  }
  return { itemSlots: 1, charSlots: 5, totalSlots: 6 };
}

/**
 * Analytical bounding box for visual shop slot 0..5 within the game client viewport.
 */
export function computeShopSlotRect(
  visualSlot: number,
  viewportW: number,
  viewportH: number,
  uiScalePercent = 100,
  theme: OverlayThemeKey = 'closure',
): OverlayRect {
  const safeSlot = Math.max(0, Math.min(5, Number.isFinite(visualSlot) ? Math.trunc(visualSlot) : 0));
  const safeW = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1920;
  const safeH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 1080;
  const clampedScale = clampUiScalePercent(uiScalePercent);
  const k = clampedScale / 90;
  const baseScale = Math.min(safeW / 1920, safeH / 1080);
  const scale = baseScale * k;
  const anchor = (k - 1) * baseScale;
  const [top, bottom] = THEME_VERTICAL_BOUNDS[theme] ?? THEME_VERTICAL_BOUNDS.closure;

  const x = safeW - 960 * scale + (-599 + safeSlot * 220) * scale - 72 * anchor;
  const y = safeH - (1080 - top) * scale - 36 * anchor;
  const width = 210 * scale;
  const height = (bottom - top) * scale + 36 * anchor;

  return { x, y, width, height };
}

/**
 * Analytical bounding boxes for the 4 left-side multiplayer teammate portraits (`avatar`)
 * and their top-aligned upper-half streaming companion strip (`strip`).
 *
 * Calibrated from 2560x1425 (2048x1140 DIP @ 1.25x DPR) real-match capture:
 * - Native square portrait white borders in 1920x1080 Unity reference canvas:
 *   x = 34.9, width = 106.8, height = 106.8, top0 = 205.8, vertical pitch = 127.33.
 * - Right-side strip aligns 1:1 with `avatar.y`, starts 8.5 ref-px right of the portrait border,
 *   and occupies ONLY the upper ~45% (~48 ref-px) so the lower ~55% native status animations
 *   (●●○ preparing dots, sword combat icon, ✓ PERFECT! clear badge) remain 100% unobstructed.
 */
export function computeCompanionSlotGeometry(
  slotIndex: number,
  viewportW: number,
  viewportH: number,
  uiScalePercent = 100,
  totalSlots = 4,
): CompanionSlotGeometry {
  const clampedTotal = Math.max(1, Math.min(4, Number.isFinite(totalSlots) ? Math.trunc(totalSlots) : 4));
  const safeSlot = Math.max(0, Math.min(clampedTotal - 1, Number.isFinite(slotIndex) ? Math.trunc(slotIndex) : 0));
  const safeW = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1920;
  const safeH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 1080;
  const uiFactor = clampUiScalePercent(uiScalePercent) / 100;
  const baseScale = Math.min(safeW / 1920, safeH / 1080);
  const scale = baseScale * uiFactor;

  // Calibrated against uncropped 2000x1125 (16:9), 2560x1425 (2K @ 1.25x DPR) 4-player captures
  // and 2-player (duo) private room captures:
  // - Native left portrait column is a vertically centered VerticalLayoutGroup (MiddleLeft pivot y=540):
  //   - 4 players: slot indices 0, 1, 2, 3 -> y_100 = 205.5, 332.3, 459.1, 585.9
  //   - 3 players (三排): centered offset +0.5 -> y_100 = 268.9, 395.7, 522.5
  //   - 2 players (双排): centered offset +1.0 -> y_100 = 332.3, 459.1
  // - At uiScale < 100%, Unity scales around MiddleLeft (y=540) so 2P/3P/4P stay vertically aligned.
  // - Right-side strip aligns 1:1 with `avatar.y`, starts 8.5 ref-px right of the portrait border,
  //   and occupies ONLY the upper ~44% (~48 ref-px) so the lower ~56% native status animations
  //   (●●○ preparing dots, sword combat icon, ✓ PERFECT! clear badge) remain 100% unobstructed.
  const centerOffsetSlots = (4 - clampedTotal) * 0.5;
  const avatarYRef100 = 205.5 + (safeSlot + centerOffsetSlots) * 126.8;
  const avatarYRef = 540 + (avatarYRef100 - 540) * uiFactor;

  const avatarX = Math.round(32.5 * scale * 10) / 10;
  const avatarY = Math.round(avatarYRef * baseScale * 10) / 10;
  const avatarSize = Math.round(109.2 * scale * 10) / 10;

  const stripX = Math.round((32.5 + 109.2 + 8.5) * scale * 10) / 10;
  const stripWidth = Math.round(232 * scale * 10) / 10;
  const stripHeight = Math.round(48 * scale * 10) / 10;

  return {
    avatar: {
      x: avatarX,
      y: avatarY,
      width: avatarSize,
      height: avatarSize,
    },
    strip: {
      x: stripX,
      y: avatarY,
      width: stripWidth,
      height: stripHeight,
    },
  };
}

/**
 * Analytical bounding box for the in-game shop LEVEL / upgrade button located to the left
 * of the first visible card slot.
 */
export function computeUpgradeBoxRect(
  totalSlots: number,
  viewportW: number,
  viewportH: number,
  uiScalePercent = 100,
  theme: OverlayThemeKey = 'closure',
): OverlayRect {
  const safeTotal = Math.max(1, Math.min(6, Number.isFinite(totalSlots) ? Math.trunc(totalSlots) : 5));
  const firstVisualSlot = Math.max(0, Math.min(5, 6 - safeTotal));
  const safeW = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1920;
  const safeH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 1080;
  const firstCard = computeShopSlotRect(firstVisualSlot, safeW, safeH, uiScalePercent, theme);

  const clampedScale = clampUiScalePercent(uiScalePercent);
  const k = clampedScale / 90;
  const baseScale = Math.min(safeW / 1920, safeH / 1080);
  const scale = baseScale * k;
  const anchor = (k - 1) * baseScale;

  let width = 150 * scale;
  const centerX = firstCard.x - 85 * scale;
  let x = centerX - width / 2;
  const minLeft = safeW >= 640 ? 6 : Math.max(2, Math.round(6 * baseScale));
  if (x < minLeft) {
    const clampedX = minLeft;
    const maxRightGap = Math.max(4, 6 * scale);
    const clampedWidth = Math.max(40 * scale, Math.min(width, firstCard.x - maxRightGap - clampedX));
    x = clampedX;
    width = Math.min(clampedWidth, Math.max(0, firstCard.x - 4 - clampedX));
  }
  const top = 808;
  const bottom = 1070;
  const y = safeH - (1080 - top) * scale - 36 * anchor;
  const height = (bottom - top) * scale + 36 * anchor;

  return { x, y, width, height };
}

function clampVisualSlot(slot: number): number {
  if (!Number.isFinite(slot)) return 0;
  return Math.max(0, Math.min(5, Math.trunc(slot)));
}

/**
 * Computes the effective shelf slot count (up to 6) accounting for extra-slot effects
 * and preserving the peak count seen within the current refresh even after buying slot 5.
 */
export function computeEffectiveTotalSlots(
  shopGoods: readonly ShopGood[],
  slotCounts: ShopSlotCounts,
  prevObservedSlots = 0,
): number {
  const baseTotal = Math.max(1, Math.min(6, Math.trunc(slotCounts.totalSlots)));
  const prevTotal = Number.isFinite(prevObservedSlots) ? Math.trunc(prevObservedSlots) : 0;
  let maxObservedSlotPlusOne = 0;
  for (const good of shopGoods) {
    const s = Math.trunc(Number.isFinite(good.slot) ? good.slot : 0);
    if (s >= 0 && s < 6 && s + 1 > maxObservedSlotPlusOne) {
      maxObservedSlotPlusOne = s + 1;
    }
  }
  return Math.min(6, Math.max(baseTotal, prevTotal, shopGoods.length, maxObservedSlotPlusOne));
}

/**
 * Maps protocol ShopGood.slot indices onto right-aligned visual slots 0..5.
 * In Arknights' AutoChessShopView, wire.py good.slot is ALWAYS right-to-left:
 * slot 0 -> visualSlot 5 (rightmost), slot 1 -> 4, ..., slot 5 -> 0 (leftmost).
 * 'ltr' mode is preserved solely as a manual compatibility fallback in calibration settings.
 */
export function resolveVisualShopSlots(
  shopGoods: readonly ShopGood[],
  slotCounts: ShopSlotCounts,
  _goodsType = 0,
  slotOrderMode: ShopSlotOrderMode = 'auto',
  prevHint: ShopSlotLayoutHint = null,
): ResolveVisualShopSlotsResult {
  if (!shopGoods.length) {
    return { items: [], nextHint: prevHint };
  }

  const mode = normalizeSlotOrderMode(slotOrderMode);

  if (mode === 'ltr') {
    const effectiveTotalSlots = computeEffectiveTotalSlots(shopGoods, slotCounts);
    const effectiveFirstVisual = Math.max(0, Math.min(5, 6 - effectiveTotalSlots));
    const slots = shopGoods.map(g => Math.trunc(Number.isFinite(g.slot) ? g.slot : 0));
    const maxSlot = Math.max(...slots);
    const items = shopGoods.map(good => {
      const s = Math.trunc(Number.isFinite(good.slot) ? good.slot : 0);
      const visualSlot = maxSlot < effectiveTotalSlots
        ? clampVisualSlot(effectiveFirstVisual + s)
        : clampVisualSlot(s);
      return { good, visualSlot };
    });
    items.sort((a, b) => a.visualSlot - b.visualSlot);
    return { items, nextHint: null };
  }

  // Standard protocol mapping ('auto' and 'rtl'): slot 0 = rightmost visualSlot 5, descending leftward
  const items = shopGoods.map(good => {
    const s = Math.trunc(Number.isFinite(good.slot) ? good.slot : 0);
    return { good, visualSlot: clampVisualSlot(5 - s) };
  });
  items.sort((a, b) => a.visualSlot - b.visualSlot);
  return { items, nextHint: null };
}
