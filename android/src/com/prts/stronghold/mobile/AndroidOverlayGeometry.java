package com.prts.stronghold.mobile;

import java.nio.ByteBuffer;

final class AndroidOverlayGeometry {
    static final class HorizontalInsets {
        final int leftInset, rightInset;
        HorizontalInsets(int leftInset, int rightInset) {
            this.leftInset = leftInset;
            this.rightInset = rightInset;
        }
    }

    static final class HorizontalInsetStabilizer {
        private int lastW = -1, lastH = -1;
        private int candLeft = -1, candRight = -1;
        private int candStreak = 0;
        private int committedLeft = -1, committedRight = -1;

        void reset() {
            lastW = -1;
            lastH = -1;
            candLeft = -1;
            candRight = -1;
            candStreak = 0;
            committedLeft = -1;
            committedRight = -1;
        }

        /**
         * Feeds a raw visual horizontal inset detection and returns a newly committed HorizontalInsets
         * only after 3 consecutive agreeing frames (±10px), suppressing transient glitches and <= 6px micro-jitter.
         */
        HorizontalInsets update(int w, int h, HorizontalInsets sample) {
            if (w != lastW || h != lastH) {
                reset();
                lastW = w;
                lastH = h;
            }
            if (sample == null) {
                candStreak = 0;
                return null;
            }
            if (candStreak > 0
                && Math.abs(sample.leftInset - candLeft) <= 10
                && Math.abs(sample.rightInset - candRight) <= 10) {
                candLeft = Math.round((candLeft * candStreak + sample.leftInset) / (float) (candStreak + 1));
                candRight = Math.round((candRight * candStreak + sample.rightInset) / (float) (candStreak + 1));
                candStreak++;
            } else {
                candLeft = sample.leftInset;
                candRight = sample.rightInset;
                candStreak = 1;
            }
            if (candStreak < 3) return null;
            if (committedLeft >= 0
                && Math.abs(candLeft - committedLeft) <= 6
                && Math.abs(candRight - committedRight) <= 6) {
                return null;
            }
            committedLeft = candLeft;
            committedRight = candRight;
            return new HorizontalInsets(committedLeft, committedRight);
        }
    }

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
        return computeScreenLayout(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct, density, -1, -1);
    }

    static ScreenLayout computeScreenLayout(
        int fullW,
        int fullH,
        int cutoutLeft,
        int cutoutRight,
        int manualMarginPct,
        float density,
        int autoLeftInset,
        int autoRightInset
    ) {
        boolean landscape = isWideHudCanvas(fullW, fullH, density);
        int leftInset;
        int rightInset;
        if (!landscape) {
            leftInset = 0;
            rightInset = 0;
        } else if (manualMarginPct >= 0) {
            int manual = resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct);
            leftInset = manual;
            rightInset = manual;
        } else if (autoLeftInset >= 0 && autoRightInset >= 0) {
            int maxInset = Math.round(fullW * 0.14f);
            leftInset = Math.max(0, Math.min(maxInset, autoLeftInset));
            rightInset = Math.max(0, Math.min(maxInset, autoRightInset));
            if (fullW - leftInset - rightInset < Math.round(fullW * 0.70f)) {
                int fallback = resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, -1);
                leftInset = fallback;
                rightInset = fallback;
            }
        } else {
            int resolved = resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, -1);
            leftInset = resolved;
            rightInset = resolved;
        }
        int gameW = Math.max(1, fullW - leftInset - rightInset), gameH = Math.max(1, fullH);
        return new ScreenLayout(fullW, fullH, leftInset, gameW, gameH, Math.min(gameW / 1920f, gameH / 1080f), landscape);
    }

    /**
     * Automatically detects the true left/right horizontal UI insets directly from a captured RGBA game frame:
     * 1. Guards against all-black loading/fade screens via center brightness sampling.
     * 2. Measures asymmetric pure-black system placeholder / notch bars on left & right independently.
     * 3. Locates the solid crimson top-left exit door rectangle (center = 105.6 ref-px) to recover the
     *    exact in-game horizontal UI margin (0px when system placeholder bar is removed, or asymmetric/symmetric
     *    when camera cutout bar or in-game screen-edge adaptation is active).
     */
    static HorizontalInsets detectHorizontalUiInsets(
        ByteBuffer buf,
        int limit,
        int w,
        int h,
        int rowStride,
        int pixelStride
    ) {
        if (buf == null || w < 320 || h < 180 || w <= h || pixelStride < 3 || rowStride < w * pixelStride) {
            return null;
        }
        int maxInset = Math.round(w * 0.14f);

        // 1. Center non-black check: ignore all-black loading / transition frames
        int centerNonBlack = 0, centerTotal = 0;
        for (int iy = 0; iy < 6; iy++) {
            int py = Math.round(h * (0.35f + 0.30f * iy / 5f));
            if (py < 0 || py >= h) continue;
            int rowOff = py * rowStride;
            for (int ix = 0; ix < 8; ix++) {
                int px = Math.round(w * (0.30f + 0.40f * ix / 7f));
                if (px < 0 || px >= w) continue;
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + 2) & 0xff;
                if (r > 12 || g > 12 || b > 12) centerNonBlack++;
                centerTotal++;
            }
        }
        if (centerTotal < 24 || centerNonBlack * 10 < centerTotal * 3) {
            return null;
        }

        // 2. Measure independent left & right pure-black system placeholder bars (if any)
        int blackLeft = 0;
        for (int x = 0; x < maxInset; x++) {
            int blk = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round(h * (0.20f + 0.60f * iy / 11f));
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                if ((buf.get(off) & 0xff) <= 8 && (buf.get(off + 1) & 0xff) <= 8 && (buf.get(off + 2) & 0xff) <= 8) {
                    blk++;
                }
            }
            if (blk >= 11) blackLeft = x + 1;
            else break;
        }
        int blackRight = 0;
        for (int x = w - 1; x >= w - maxInset; x--) {
            int blk = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round(h * (0.20f + 0.60f * iy / 11f));
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                if ((buf.get(off) & 0xff) <= 8 && (buf.get(off + 1) & 0xff) <= 8 && (buf.get(off + 2) & 0xff) <= 8) {
                    blk++;
                }
            }
            if (blk >= 11) blackRight = w - x;
            else break;
        }

        // 3. Locate the solid crimson exit door box in the top-left HUD strip (y_ref = 36..118)
        float baseScale = Math.min(Math.max(1, w - blackLeft - blackRight) / 1920f, h / 1080f);
        if (baseScale <= 0f) return null;
        int scanEnd = Math.min(w - 1, blackLeft + maxInset + Math.round(185f * baseScale));
        int stepX = Math.max(1, (int) Math.floor(baseScale));
        int minDoorW = Math.max(12, Math.round(56f * baseScale));
        int maxDoorW = Math.max(minDoorW + 8, Math.round(115f * baseScale));
        int maxGap = Math.max(3, Math.round(6f * baseScale));

        int runStart = -1, runEnd = -1, bestStart = -1, bestEnd = -1, gap = 0;
        for (int x = blackLeft; x <= scanEnd; x += stepX) {
            int crim = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round((36f + 82f * (iy + 0.5f) / 12f) * baseScale);
                if (py < 0 || py >= h) continue;
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + 2) & 0xff;
                if (isCrimsonExitPixel(r, g, b)) crim++;
            }
            if (crim >= 5) {
                if (runStart < 0) runStart = x;
                runEnd = x;
                gap = 0;
            } else if (runStart >= 0) {
                gap += stepX;
                if (gap > maxGap) {
                    int rw = runEnd - runStart + 1;
                    if (rw >= minDoorW && rw <= maxDoorW) {
                        bestStart = runStart;
                        bestEnd = runEnd;
                        break;
                    }
                    runStart = -1;
                    runEnd = -1;
                    gap = 0;
                }
            }
        }
        if (bestStart < 0 && runStart >= 0) {
            int rw = runEnd - runStart + 1;
            if (rw >= minDoorW && rw <= maxDoorW) {
                bestStart = runStart;
                bestEnd = runEnd;
            }
        }
        if (bestStart < 0) return null;

        // Solid crimson exit door center is calibrated at 105.6 ref-px from game UI left edge (0.0-0.2px error on PC & Android)
        float doorCenter = (bestStart + bestEnd) * 0.5f;
        int rawLeft = Math.round(doorCenter - 105.6f * baseScale);
        int internalMargin = Math.max(0, Math.min(maxInset, rawLeft - blackLeft));
        // Snap tiny noise (<= 6px) near 0 cleanly to 0 when no black bar exists
        if (internalMargin <= 6) internalMargin = 0;
        int uiLeft = Math.min(maxInset, blackLeft + internalMargin);
        int uiRight = Math.min(maxInset, blackRight + internalMargin);
        return new HorizontalInsets(uiLeft, uiRight);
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
