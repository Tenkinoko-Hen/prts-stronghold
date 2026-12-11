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

    static int resolveHorizontalInset(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct) {
        if (manualMarginPct >= 0) return Math.round(fullW * (Math.min(12, manualMarginPct) / 100f));
        int rawCutout = Math.max(0, Math.max(cutoutLeft, cutoutRight));
        if (rawCutout > 0) return Math.min(rawCutout, Math.round(fullW * 0.12f));
        if (fullH > 0 && (float) fullW / fullH > 2.10f)
            return Math.max(0, Math.round((fullW - fullH * 2.01f) * 0.5f));
        return 0;
    }

    static ScreenLayout computeScreenLayout(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct) {
        boolean landscape = fullW > fullH;
        int insetX = landscape ? resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct) : 0;
        int gameW = Math.max(1, fullW - insetX * 2), gameH = Math.max(1, fullH);
        return new ScreenLayout(fullW, fullH, insetX, gameW, gameH, Math.min(gameW / 1920f, gameH / 1080f), landscape);
    }

    static int leftCompanionX(ScreenLayout layout) {
        return layout.gameLeft + Math.round(150.2f * layout.scale);
    }
    static int leftCompanionSlotY(ScreenLayout layout, int slotIndex) {
        return Math.round((207f + Math.max(0, Math.min(3, slotIndex)) * 126.2f) * layout.scale);
    }
    static int leftCompanionSlotPitch(ScreenLayout layout) {
        return Math.max(1, Math.round(126.2f * layout.scale));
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
