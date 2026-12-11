package com.prts.stronghold.mobile;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Set;

public final class OverlayRoundContinuityTest {
    private static int checks;

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }

    private static void testOverlayGeometry() {
        int[][] screens = {
            // 宽、高、安全边距、左框 x/y、行距、第一张商店卡 x/y/宽/高
            {1920,1080,0,150,207,126,180,774,233,295},
            {2000,899,97,222,172,105,454,644,194,246},
            {2400,1080,115,265,207,126,545,774,233,295},
            {2520,1080,175,325,207,126,605,774,233,295},
            {2560,1600,0,200,276,168,240,1192,311,393},
            {2048,1536,0,160,221,135,192,1209,249,315}
        };
        for (int[] row : screens) {
            AndroidOverlayGeometry.ScreenLayout layout = AndroidOverlayGeometry.computeScreenLayout(row[0], row[1], 0, 0, -1);
            check(layout.gameLeft == row[2] && layout.gameH == row[1], "viewport " + row[0]);
            check(AndroidOverlayGeometry.leftCompanionX(layout) == row[3]
                && AndroidOverlayGeometry.leftCompanionSlotY(layout, 0) == row[4]
                && AndroidOverlayGeometry.leftCompanionSlotPitch(layout) == row[5], "companion " + row[0]);
            AndroidOverlayGeometry.RectInt first = AndroidOverlayGeometry.computeShopSlotRect(layout, 0);
            check(first.x == row[6] && first.y == row[7] && first.width == row[8] && first.height == row[9], "shop " + row[0]);
            AndroidOverlayGeometry.RectInt bounds = AndroidOverlayGeometry.computeShopStripBounds(layout);
            AndroidOverlayGeometry.RectInt last = AndroidOverlayGeometry.computeShopSlotRect(layout, 5);
            check(bounds.x == first.x - 6 && bounds.y == first.y - 6
                && bounds.x + bounds.width == Math.min(row[0], last.x + last.width + 6)
                && bounds.y + bounds.height == Math.min(row[1], first.y + first.height + 6), "shop strip bounds");
        }
        for (int slot = 0; slot < 6; slot++) check(AndroidOverlayGeometry.resolveVisualShopSlot(slot) == 5-slot, "slot reversal");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 13, 62, -1) == 62, "cutout precedence");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 13, 62, 0) == 0, "manual zero");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 13, 62, 7) == 140, "manual margin");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 500, 0, -1) == 240, "cutout cap");
        check(OverlayService.normalizeCutoutMarginPct(-5) == -1 && OverlayService.normalizeCutoutMarginPct(19) == 12
            && OverlayService.normalizeCutoutMarginPct(0) == 0, "margin preference limits");
        for (String phase : Arrays.asList("idle", "lobby", "end"))
            check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("dps", phase, 15, true, true)), phase);
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "battle_wait", 5, true, false)), "battle_wait -> leak");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "boss_wait", 13, true, false)), "boss_wait -> dps");
    }

    private static void testShopHighlights() {
        String[] names = {"追金", "核心", "装备", "过渡", "已购", "已金"};
        List<BattleCaptureState.ShopGoodSnapshot> goods = new ArrayList<>();
        for (int i = 0; i < names.length; i++)
            goods.add(new BattleCaptureState.ShopGoodSnapshot(i, 1, i, i == 4, "", "", names[i], i == 2));
        Set<String> core = new java.util.HashSet<>(Arrays.asList("追金", "核心", "已购", "已金"));
        Set<String> transition = new java.util.HashSet<>(Arrays.asList(names));
        for (String phase : Arrays.asList("prep", "special_prep", "battle", "end")) {
            BattleCaptureState.TelemetrySnapshot snap = new BattleCaptureState.TelemetrySnapshot(true, 4, phase, 1,
                20, 0, 0, null, null, null, false, null, null, null, null, "", goods,
                Collections.singletonMap("追金", 2), Collections.singleton("已金"), 1L);
            java.util.Map<Integer, String> matches = OverlayService.computeShopHighlights(snap, core, transition, Collections.singleton("装备"));
            if (phase.endsWith("prep")) {
                check(matches.size() == 4 && "差1追金".equals(matches.get(5)) && "核心必抓".equals(matches.get(4))
                    && "目标装备".equals(matches.get(3)) && "过渡推荐".equals(matches.get(2)), "highlight priority/purchase/golden");
            } else check(matches.isEmpty(), "hide shop outside preparation");
        }
    }

    public static void main(String[] args) {
        testOverlayGeometry();
        testShopHighlights();
        check(OverlayService.staleStripRound(4, 9, false, true, false), "remount during live follow");
        check(!OverlayService.staleStripRound(4, 9, true, true, false), "manual rewind during VPN capture");
        check(!OverlayService.staleStripRound(1, 9, true, true, true), "manual rewind immediately after expand");
        check(!OverlayService.staleStripRound(10, 9, false, true, false), "advance");
        check(!OverlayService.staleStripRound(4, 9, false, false, false), "offline rewind");
        check(OverlayService.staleStripRound(1, 9, false, false, true), "initial round after expand");

        // 切换阵容（headline 变化）即使 round < current 也不整包丢弃，但保持回合号不倒退
        check(OverlayService.resolveStripRound(1, 7, false, true, false, "新阵容B", "旧阵容A") == 7,
            "comp switch preserves higher pendingRound without dropping headline");
        check(OverlayService.resolveStripRound(1, 7, false, false, true, "新阵容B", "旧阵容A") == 7,
            "comp switch immediately after expand preserves round");
        check(OverlayService.resolveStripRound(8, 7, false, true, false, "新阵容B", "旧阵容A") == 8,
            "comp switch with higher round advances round");
        // 同阵容（headline 未变或为空）过期包仍拦截返回 -1
        check(OverlayService.resolveStripRound(1, 7, false, true, false, "旧阵容A", "旧阵容A") == -1,
            "same comp stale packet still dropped");
        check(OverlayService.resolveStripRound(4, 7, false, true, false, "", "旧阵容A") == -1,
            "empty headline stale packet still dropped");

        // cleanDerivedPrefix 全局剔除各种【推导】前缀变体
        check("推荐 3 本 · 稳血过渡".equals(
            OverlayService.cleanDerivedPrefix("推荐 3 本 · 【推导】稳血过渡（推导）(推导) [推导]")),
            "global cleanDerivedPrefix removes inline derived tags");
        check("保血锁前四".equals(OverlayService.cleanDerivedPrefix("推导：保血锁前四")),
            "cleanDerivedPrefix keeps leading 推导： stripping");

        // 切阵首包携带过期 R1 时仅刷新标题，不覆盖当前 R7 的 tier/grabHint/detail
        OverlayService.resetPendingStripForTests();
        check(OverlayService.applyPendingStripUpdate(
            7, 4, 3, "旧阵容A", "干员A", "核心 2/4", "", "装备A", "R7 升四本",
            false, true, false), "seed comp A at R7");
        check(OverlayService.getCurrentRound() == 7, "round at 7");
        check(OverlayService.getPendingTierForTests() == 4, "tier at 4");

        check(OverlayService.applyPendingStripUpdate(
            1, 1, 1, "新阵容B", "干员B1", "核心 0/4", "警告", "装备B", "R1 一本找低星",
            false, true, false), "stale comp switch refreshes headline");
        check(OverlayService.getCurrentRound() == 7, "stale comp switch keeps R7");
        check("新阵容B".equals(OverlayService.getPendingHeadlineForTests()), "headline updated to 新阵容B");
        check(OverlayService.getPendingTierForTests() == 4, "stale R1 tier does not overwrite R7 tier");
        check(OverlayService.getPendingPrevTierForTests() == 3, "stale R1 prevTier does not overwrite R7 prevTier");
        check("干员A".equals(OverlayService.getPendingGrabHintForTests()), "stale R1 grabHint does not overwrite R7 grabHint");
        check("核心 2/4".equals(OverlayService.getPendingProgressForTests()), "stale R1 progress does not overwrite R7 progress");
        check("".equals(OverlayService.getPendingBanWarningForTests()), "stale R1 banWarning does not overwrite R7");
        check("装备A".equals(OverlayService.getPendingLoadoutHintForTests()), "stale R1 loadout does not overwrite R7");
        check("R7 升四本".equals(OverlayService.getPendingDetailForTests()), "stale R1 detail does not overwrite R7 detail");

        // 同阵容过期 R1 包仍整包丢弃
        check(!OverlayService.applyPendingStripUpdate(
            1, 1, 1, "新阵容B", "干员B1", "核心 0/4", "", "", "R1 过期",
            false, true, false), "same comp stale R1 packet dropped");

        // 紧随其后的 R7 同步包完整更新新阵容 B 的 R7 指令
        check(OverlayService.applyPendingStripUpdate(
            7, 5, 4, "新阵容B", "干员B7", "核心 3/4", "", "装备B7", "R7 新阵升五本",
            false, true, false), "follow-up R7 packet applies full comp B state");
        check(OverlayService.getCurrentRound() == 7, "round stays 7");
        check(OverlayService.getPendingTierForTests() == 5, "tier updated to 5");
        check(OverlayService.getPendingPrevTierForTests() == 4, "prevTier updated to 4");
        check("干员B7".equals(OverlayService.getPendingGrabHintForTests()), "grabHint updated to R7");
        check("R7 新阵升五本".equals(OverlayService.getPendingDetailForTests()), "detail updated to R7");

        // ===== HUD 2.0 状态归一化与展示标签 =====
        check("center".equals(OverlayService.normalizeHudDock(null)), "dock null -> center");
        check("center".equals(OverlayService.normalizeHudDock("invalid")), "dock invalid -> center");
        check("right".equals(OverlayService.normalizeHudDock(" RIGHT ")), "dock right normalized");
        check("left".equals(OverlayService.normalizeHudDock("left")), "dock left normalized");

        check("auto".equals(OverlayService.normalizeLeftCompanionMode(null)), "leftMode null -> auto");
        check("auto".equals(OverlayService.normalizeLeftCompanionMode("unknown")), "leftMode unknown -> auto");
        check("bonds".equals(OverlayService.normalizeLeftCompanionMode("bonds")), "leftMode bonds");
        check("leak".equals(OverlayService.normalizeLeftCompanionMode("LEAK")), "leftMode leak");
        check("dps".equals(OverlayService.normalizeLeftCompanionMode("dps")), "leftMode dps");
        check("off".equals(OverlayService.normalizeLeftCompanionMode("off")), "leftMode off");

        check("minimal".equals(OverlayService.normalizeLeftCompanionStyle(null)), "style null -> minimal");
        check("minimal".equals(OverlayService.normalizeLeftCompanionStyle("other")), "style invalid -> minimal");
        check("frosted".equals(OverlayService.normalizeLeftCompanionStyle("FROSTED")), "style frosted");

        check("closure".equals(OverlayService.normalizeHudTheme(null)), "theme null -> closure");
        check("protocol".equals(OverlayService.normalizeHudTheme("protocol")), "theme protocol");
        check("ursus".equals(OverlayService.normalizeHudTheme("URSUS")), "theme ursus");
        check("endfield".equals(OverlayService.normalizeHudTheme("endfield")), "theme endfield");
        check("closure".equals(OverlayService.normalizeHudTheme("nope")), "theme invalid -> closure");

        check("左标:自动 ▾".equals(OverlayService.leftModeButtonLabel("auto")), "label auto");
        check("左标:盟约 ▾".equals(OverlayService.leftModeButtonLabel("bonds")), "label bonds");
        check("左标:漏兜 ▾".equals(OverlayService.leftModeButtonLabel("leak")), "label leak");
        check("左标:DPS ▾".equals(OverlayService.leftModeButtonLabel("dps")), "label dps");
        check("左标:已关 ▾".equals(OverlayService.leftModeButtonLabel("off")), "label off");

        check(OverlayService.alphaPctForIndex(0) == 100, "alpha index 0 -> 100");
        check(OverlayService.alphaPctForIndex(1) == 86, "alpha index 1 -> 86");
        check(OverlayService.alphaPctForIndex(2) == 72, "alpha index 2 -> 72");
        check(OverlayService.alphaPctForIndex(9) == 100, "alpha out-of-range -> 100");

        // ===== HUD 2.0 阶段自动视图推导（auto -> bonds / leak / dps / off）=====
        check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("off", "prep", 8, true, false)),
            "off hides companion even with multi-seat telemetry");
        check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "prep", 8, false, false)),
            "solo / no multi-seat hides companion in auto");
        check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("bonds", "prep", 8, false, false)),
            "solo / no multi-seat hides companion even when locked");
        check("bonds".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "prep", 8, true, false)),
            "auto + prep -> bonds");
        check("bonds".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "special_prep", 1, true, false)),
            "auto + special_prep -> bonds");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "battle", 8, true, false)),
            "auto + battle -> leak");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "assist", 8, true, false)),
            "auto + assist -> leak");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "boss", 14, true, true)),
            "auto + boss -> dps");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "prep", 15, true, false)),
            "auto + R15 -> dps");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("leak", "prep", 8, true, false)),
            "locked leak overrides prep phase");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("dps", "prep", 5, true, false)),
            "locked dps overrides prep phase");
        check("bonds".equals(OverlayService.resolveEffectiveLeftCompanionView("bonds", "boss", 15, true, true)),
            "locked bonds overrides boss phase");

        // ===== HUD 2.0 席位排序（默认原席位序 vs 血量降序 + 淘汰沉底）=====
        List<BattleCaptureState.BondStatus> yanAndSwift = Arrays.asList(
            new BattleCaptureState.BondStatus("炎", 6, 3, true),
            new BattleCaptureState.BondStatus("迅捷", 2, 2, true)
        );
        List<BattleCaptureState.BondStatus> yanClash = Arrays.asList(
            new BattleCaptureState.BondStatus("炎", 4, 3, true),
            new BattleCaptureState.BondStatus("迅捷", 4, 2, true)
        );
        List<BattleCaptureState.BondStatus> ursusKo = Collections.singletonList(
            new BattleCaptureState.BondStatus("乌萨斯", 3, 3, true)
        );
        BattleCaptureState.SeatLeakRow seat4 = new BattleCaptureState.SeatLeakRow(4, "四席", false, 28, 5, 2, 1, 1, 1, yanClash);
        BattleCaptureState.SeatLeakRow seat2 = new BattleCaptureState.SeatLeakRow(2, "二席", false, 42, 4, 0, 3, 0, 0, ursusKo);
        BattleCaptureState.SeatLeakRow seat3Ko = new BattleCaptureState.SeatLeakRow(3, "三席", false, 0, 3, 4, 0, 2, 2, ursusKo);
        BattleCaptureState.SeatLeakRow seat1 = new BattleCaptureState.SeatLeakRow(1, "一席", true, 42, 4, 0, 5, 0, 0, yanAndSwift);
        List<BattleCaptureState.SeatLeakRow> unsorted = new ArrayList<>(Arrays.asList(seat4, seat2, seat3Ko, seat1));

        List<BattleCaptureState.SeatLeakRow> bySeat = OverlayService.sortCompanionSeatsToMatchNativeHud(unsorted, false);
        check(bySeat.size() == 4
            && bySeat.get(0).seat == 1 && bySeat.get(1).seat == 2 && bySeat.get(2).seat == 3 && bySeat.get(3).seat == 4,
            "default sort preserves fixed 1..4 seat order");
        check(unsorted.get(0).seat == 4, "sort does not mutate caller list");

        List<BattleCaptureState.SeatLeakRow> byHpSinkKo = OverlayService.sortCompanionSeatsToMatchNativeHud(unsorted, true);
        check(byHpSinkKo.size() == 4
            && byHpSinkKo.get(0).seat == 1 && byHpSinkKo.get(1).seat == 2
            && byHpSinkKo.get(2).seat == 4 && byHpSinkKo.get(3).seat == 3,
            "koSinkSort orders alive by HP desc, breaks ties by seat asc, and sinks KO seat 3 to bottom");
        check(OverlayService.sortCompanionSeatsToMatchNativeHud(null, false).isEmpty(), "null seat list safe");

        // ===== 核心盟约撞车检测（仅统计存活席位中的核心盟约，附加盟约不报撞）=====
        Set<String> clashes = OverlayService.detectClashingCoreCovenants(bySeat);
        check(clashes.contains("炎"), "two alive seats activating 炎 triggers core clash");
        check(!clashes.contains("乌萨斯"), "one alive + one KO seat activating 乌萨斯 does not trigger clash");
        check(!clashes.contains("迅捷"), "sub-covenant 迅捷 does not trigger core clash");

        // ===== 多席位联机判定 & 中文伤害单位 =====
        BattleCaptureState.SeatLeakRow empty2 = new BattleCaptureState.SeatLeakRow(2, "2P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.SeatLeakRow empty3 = new BattleCaptureState.SeatLeakRow(3, "3P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.SeatLeakRow empty4 = new BattleCaptureState.SeatLeakRow(4, "4P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.LeakSnapshot soloLeak = new BattleCaptureState.LeakSnapshot(
            0, 0, 0, 0, Arrays.asList(seat1, empty2, empty3, empty4), Collections.<BattleCaptureState.EnemyCount>emptyList());
        BattleCaptureState.BossSnapshot emptyBoss = new BattleCaptureState.BossSnapshot(
            "", "终局首领", -1, 0, -1, 0, 0, 1, Collections.<BattleCaptureState.BossPlayerRow>emptyList());
        BattleCaptureState.TelemetrySnapshot soloSnap = new BattleCaptureState.TelemetrySnapshot(
            true, 8, "prep", 1, 42, 6, 8,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, soloLeak, soloLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(!OverlayService.hasMultiSeatTelemetry(null), "null telemetry is not multi-seat");
        check(!OverlayService.hasMultiSeatTelemetry(soloSnap), "solo mode with placeholder seats is not multi-seat");

        BattleCaptureState.LeakSnapshot coopLeak = new BattleCaptureState.LeakSnapshot(
            0, 6, 9, 3, bySeat, Collections.<BattleCaptureState.EnemyCount>emptyList());
        BattleCaptureState.TelemetrySnapshot coopSnap = new BattleCaptureState.TelemetrySnapshot(
            true, 8, "prep", 1, 42, 6, 8,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, coopLeak, coopLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(OverlayService.hasMultiSeatTelemetry(coopSnap), "coop telemetry with >=2 populated seats detected");

        BattleCaptureState.TelemetrySnapshot stoppedCoopSnap = new BattleCaptureState.TelemetrySnapshot(
            false, 8, "prep", 1, 42, 6, 8,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, coopLeak, coopLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(!OverlayService.hasMultiSeatTelemetry(stoppedCoopSnap), "vpnRunning=false disables multi-seat companion");

        check("0".equals(OverlayService.formatCompanionDamageCn(0)), "fmt 0");
        check("9800".equals(OverlayService.formatCompanionDamageCn(9800)), "fmt < 1w");
        check("196.4万".equals(OverlayService.formatCompanionDamageCn(1964000)), "fmt wan");
        check("1.25亿".equals(OverlayService.formatCompanionDamageCn(125000000)), "fmt yi");

        // ===== 悬浮球 <-> 顶栏折叠状态机（横屏默认顶栏，点收球缩球，竖屏默认悬浮球）=====
        check(!OverlayService.isBallCollapsedState(true, false, true, false), "landscape defaults to ribbon");
        check(OverlayService.isBallCollapsedState(true, true, false, false), "landscape minimized shows ball");
        check(!OverlayService.isBallCollapsedState(true, true, true, true), "expanded drawer never stays in ball mode");
        check(OverlayService.isBallCollapsedState(false, false, true, false), "portrait defaults to mini ball");
        check(!OverlayService.isBallCollapsedState(false, false, false, false), "portrait tap ball expands ribbon");

        // ===== 未开局不伪造 R01 =====
        BattleCaptureState.TelemetrySnapshot idleSnap = new BattleCaptureState.TelemetrySnapshot(
            true, 0, "idle", 1, -1, -1, 0,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, soloLeak, soloLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(OverlayService.resolveActiveMatchRound(idleSnap, 0) == 0, "idle round=0 resolves to 0 (待开局)");
        check(OverlayService.resolveActiveMatchRound(coopSnap, 0) == 8, "live match round resolves to 8");
        check(OverlayService.resolveActiveMatchRound(null, 5) == 5, "pending manual round resolves to 5");

        // ===== 左框防冲突：已就绪/有备战态/有上阵人绝不追加「选牌中」=====
        check(!OverlayService.shouldShowPickingPlaceholder(false, 0, true, true, 0), "ready seat never shows picking placeholder");
        check(!OverlayService.shouldShowPickingPlaceholder(false, 0, true, false, 0), "prep-ready badge already shown -> no duplicate picking text");
        check(!OverlayService.shouldShowPickingPlaceholder(false, 0, false, false, 2), "deployed units > 0 -> no picking text");
        check(!OverlayService.shouldShowPickingPlaceholder(false, 1, false, false, 0), "bond already shown -> no picking text");
        check(!OverlayService.shouldShowPickingPlaceholder(true, 0, false, false, 0), "KO seat -> no picking text");
        check(OverlayService.shouldShowPickingPlaceholder(false, 0, false, false, 0), "non-prep empty seat allows fallback");

        // ===== 意向盟约计数严格走 opCount 且钳制 < threshold（杜绝 坚守2/2 与 0 人残余层数）=====
        BattleCaptureState.BondStatus steadStackBug = new BattleCaptureState.BondStatus("steadShip", "坚守", 2, 1, 2, 0, 2, 2, false);
        check(OverlayService.resolveIntentBondCount(steadStackBug) == 1, "inactive 1-op 2-stack bond shows 1/2, not 2/2");
        BattleCaptureState.BondStatus zeroOpLeftover = new BattleCaptureState.BondStatus("indomShip", "不屈", 4, 0, 4, 0, 4, 2, false);
        check(OverlayService.resolveIntentBondCount(zeroOpLeftover) == 0, "0-op leftover stacks suppressed");
        BattleCaptureState.BondStatus activeYan = new BattleCaptureState.BondStatus("yanShip", "炎", 9, 3, 9, 0, 9, 3, true);
        check(OverlayService.resolveIntentBondCount(activeYan) == 0, "active bond skipped from intent");
        BattleCaptureState.BondStatus arcaneOne = new BattleCaptureState.BondStatus("arcaneShip", "奥术", 1, 1, 0, 0, 0, 2, false);
        check(OverlayService.resolveIntentBondCount(arcaneOne) == 1, "arcane 1/2 intent kept");

        // ===== 策略家短名与 SeatLeakRow 扩展字段对齐 PC =====
        check("鸭爵".equals(BattleCaptureState.shortStrategistName("鸭爵·“神秘顾客”")), "short strategist duck");
        check("大嘴莫布".equals(BattleCaptureState.shortStrategistName("大嘴莫布·全场聚焦")), "short strategist mob");
        check("Pith".equals(BattleCaptureState.shortStrategistName("盟约·辅助干员")), "short strategist pith");
        check("伊奥莱塔·罗素".equals(BattleCaptureState.shortStrategistName("伊奥莱塔·罗素")), "keep full Ioletta");
        check("Mech".equals(BattleCaptureState.shortStrategistName("Mechanist·机械师")), "short mechanist");
        BattleCaptureState.SeatLeakRow richSeat = new BattleCaptureState.SeatLeakRow(
            2, "队友B", false, 24, 2, 0, 1, 0, 0, yanAndSwift, "鸭爵", 3, 1);
        check("鸭爵".equals(richSeat.strategist) && richSeat.deployedCount == 3 && richSeat.goldenCount == 1,
            "SeatLeakRow carries strategist and unit counts");

        System.out.println("OverlayRoundContinuity: " + checks + " checks passed");
    }
}
