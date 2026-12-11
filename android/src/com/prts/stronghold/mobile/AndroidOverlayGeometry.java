package com.prts.stronghold.mobile;

final class AndroidOverlayGeometry {
    static final class RectInt {
        final int x, y, width, height;
        RectInt(int x, int y, int width, int height) {
            this.x = x;
            this.y = y;
            this.width = width;
            this.height = height;
        }
    }

    static final class ScreenLayout {
        final int fullW, fullH, gameLeft, gameW, gameH;
        final float scale;
        final boolean landscape;
        ScreenLayout(int fullW, int fullH, int gameLeft, int gameW, int gameH, float scale, boolean landscape) {
            this.fullW = fullW;
            this.fullH = fullH;
            this.gameLeft = gameLeft;
            this.gameW = gameW;
            this.gameH = gameH;
            this.scale = scale;
            this.landscape = landscape;
        }
    }

    static boolean isWideHudCanvas(int fullW, int fullH, float density) {
        if (fullW > fullH) return true;
        float d = density > 0f ? density : 0f;
        return d > 0f && Math.min(fullW, fullH) / d >= 580f;
    }

    static int resolveHorizontalInset(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct) {
        if (manualMarginPct >= 0) return Math.round(fullW * (Math.min(12, manualMarginPct) / 100f));
        int maxInset = Math.round(fullW * 0.12f);
        int rawCutout = Math.max(0, Math.max(cutoutLeft, cutoutRight));
        int cutoutInset = rawCutout > 0 ? Math.min(rawCutout, maxInset) : 0;
        int ultraWideInset = 0;
        if (fullH > 0 && (float) fullW / fullH > 2.10f) {
            ultraWideInset = Math.min(maxInset, Math.max(0, Math.round((fullW - fullH * 2.01f) * 0.5f)));
        }
        return Math.max(cutoutInset, ultraWideInset);
    }

    static ScreenLayout computeScreenLayout(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct) {
        return computeScreenLayout(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct, 0f);
    }

    static ScreenLayout computeScreenLayout(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct, float density) {
        boolean landscape = isWideHudCanvas(fullW, fullH, density);
        int insetX = landscape ? resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct) : 0;
        int gameW = Math.max(1, fullW - insetX * 2), gameH = Math.max(1, fullH);
        return new ScreenLayout(fullW, fullH, insetX, gameW, gameH, Math.min(gameW / 1920f, gameH / 1080f), landscape);
    }

    static int leftCompanionX(ScreenLayout layout) {
        return layout.gameLeft + Math.round(150.2f * layout.scale);
    }
    static int leftCompanionSlotY(ScreenLayout layout, int slotIndex) {
        return leftCompanionSlotY(layout, slotIndex, 4);
    }
    static int leftCompanionSlotY(ScreenLayout layout, int slotIndex, int totalSlots) {
        int clampedTotal = Math.max(1, Math.min(4, totalSlots));
        int clampedSlot = Math.max(0, Math.min(clampedTotal - 1, slotIndex));
        float centerOffsetSlots = (4 - clampedTotal) * 0.5f;
        float excessY = Math.max(0f, layout.fullH - 1080f * layout.scale);
        return Math.round(excessY * 0.5f + (207f + (clampedSlot + centerOffsetSlots) * 126.2f) * layout.scale);
    }
    static int leftCompanionSlotPitch(ScreenLayout layout) {
        return Math.max(1, Math.round(126.2f * layout.scale));
    }
    static boolean isCrimsonExitPixel(int r, int g, int b) {
        return r >= 48 && (r - g) >= 25 && (r - b) >= 25 && (10 * r) >= (18 * g) && (10 * r) >= (18 * b);
    }
    static boolean isDetailBlueBarPixel(int r, int g, int b) {
        return b >= 165 && (b - r) >= 90 && g >= 85 && g <= 230 && r <= 95;
    }
    static final class BoardHudProbeState {
        boolean boardAnchorSeenOnce;
        int hideStreak;
        boolean hidden;

        void reset() {
            boardAnchorSeenOnce = false;
            hideStreak = 0;
            hidden = false;
        }

        boolean update(boolean exitDoorBlockedByHud, float crimsonPct, boolean blueBarDetected) {
            if (blueBarDetected) {
                if (!exitDoorBlockedByHud && crimsonPct >= 0.22f) {
                    boardAnchorSeenOnce = true;
                }
                hideStreak++;
                if (hideStreak >= 2) hidden = true;
                return hidden;
            }
            if (!exitDoorBlockedByHud) {
                if (crimsonPct >= 0.22f) {
                    boardAnchorSeenOnce = true;
                    hideStreak = 0;
                    hidden = false;
                    return false;
                }
                if (crimsonPct < 0.08f) {
                    if (boardAnchorSeenOnce) {
                        hideStreak++;
                        if (hideStreak >= 2) hidden = true;
                    } else {
                        hideStreak = 0;
                        hidden = false;
                    }
                    return hidden;
                }
                return hidden;
            }
            hideStreak = 0;
            hidden = false;
            return false;
        }
    }
    static int resolveVisualShopSlot(int protocolSlot) {
        return Math.max(0, Math.min(5, 5 - protocolSlot));
    }
    static RectInt computeShopSlotRect(ScreenLayout layout, int visualSlot) {
        int slot = Math.max(0, Math.min(5, visualSlot));
        float k = 100f / 90f, sc = layout.scale * k, anchor = (k - 1f) * layout.scale;
        int right = layout.gameLeft + layout.gameW;
        return new RectInt(Math.round(right - 960f * sc + (-599f + slot * 220f) * sc - 72f * anchor),
            Math.round(layout.fullH - 272f * sc - 36f * anchor),
            Math.max(1, Math.round(210f * sc)), Math.max(1, Math.round(262f * sc + 36f * anchor)));
    }
    static RectInt computeShopStripBounds(ScreenLayout layout) {
        RectInt first = computeShopSlotRect(layout, 0), last = computeShopSlotRect(layout, 5);
        int x = Math.max(0, first.x - 6), y = Math.max(0, first.y - 6);
        return new RectInt(x, y, Math.max(0, Math.min(layout.fullW, last.x + last.width + 6) - x),
            Math.max(0, Math.min(layout.fullH, first.y + first.height + 6) - y));
    }
}
