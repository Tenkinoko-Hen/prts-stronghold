package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 手机免 Root 实时抓包对局聚合状态（v3.1）：
 * - 开局 300 帧自动同步 26 项 Ban 选、4 名玩家名与 Boss ID；
 * - 记录每回合下波出怪清单（保留 enemyId 供迷你条直接显示实机图标）；
 * - 按回合完整追踪 4 名玩家的漏怪、协防兜底、被兜与逃跑数量，同时支持「累计」与「单回合」视图；
 * - Boss 战实时追踪 4 名玩家的总伤害、DPS（/s）、占比（%）、排名（#1–#4）及 Boss 剩余血量百分比。
 */
final class BattleCaptureState {
    static final class EnemyCount {
        final String enemyId;
        final String name;
        final int count;
        EnemyCount(String enemyId, String name, int count) {
            this.enemyId = enemyId;
            this.name = name;
            this.count = count;
        }
    }

    static final class RoundWave {
        final String matchKey;
        final int round;
        final List<EnemyCount> enemies;
        RoundWave(String matchKey, int round, List<EnemyCount> enemies) {
            this.matchKey = matchKey;
            this.round = round;
            this.enemies = enemies;
        }
    }

    static final class BondStatus {
        final String bondId;
        final int bondIdent;
        final String name;
        final int count;      // 兼容既有 HUD/单测展示口径（叠层盟约为 stacks，否则为 opCount）
        final int opCount;    // 真实在场人数（raw[6] 或客户端推算人数）
        final int baseStacks;
        final int tempStacks;
        final int stacks;
        final int threshold;
        final boolean active;
        BondStatus withStacks(int base, int temp) {
            int total = Math.min(999, base + temp);
            return new BondStatus(bondId, name, total > 0 ? total : opCount, opCount, base, temp, total, threshold, active);
        }
        BondStatus(String name, int count, int threshold) {
            this(name, count, threshold, "独行".equals(name) ? (count == 1) : (count >= threshold));
        }
        BondStatus(String name, int count, int threshold, boolean active) {
            this(bondIdForCovenantName(name), name, count, count, 0, 0, 0, threshold, active);
        }
        BondStatus(String bondId, String name, int displayCount, int opCount, int baseStacks, int tempStacks, int stacks, int threshold, boolean active) {
            this.bondId = bondId != null ? bondId : "";
            this.bondIdent = StrongholdWireDecoder.bondIdent(bondId);
            this.name = name;
            this.count = Math.min(999, Math.max(0, displayCount));
            this.opCount = Math.min(999, Math.max(0, opCount));
            this.baseStacks = Math.min(999, Math.max(0, baseStacks));
            this.tempStacks = Math.min(999, Math.max(0, tempStacks));
            this.stacks = Math.min(999, Math.max(0, stacks));
            this.threshold = threshold;
            this.active = active;
        }
    }

    static final class SeatLeakRow {
        final int seat;
        final String name;
        final boolean isSelf;
        final int hp;
        final int gameState, connState;
        final boolean eliminated;
        final int shopLevel; // 1..6, 0 if unknown
        final boolean leakKnown, assistKnown, escapeKnown;
        final int leaked;    // 本人漏出总数
        final int assisted;  // 帮队友兜底击杀数
        final int covered;   // 本人漏怪中被队友兜住数
        final int escaped;   // 本人漏怪中最终未兜住逃跑数
        final List<BondStatus> bonds;
        final boolean bondsPending;
        final String strategist; // 策略家短名（去技能后缀，对齐 PC 伴生条）
        final int deployedCount;
        final int goldenCount;
        SeatLeakRow(int seat, String name, boolean isSelf, int hp, int shopLevel, int leaked, int assisted, int covered, int escaped, List<BondStatus> bonds) {
            this(seat, name, isSelf, hp, shopLevel, leaked, assisted, covered, escaped, bonds, "", 0, 0);
        }
        SeatLeakRow(int seat, String name, boolean isSelf, int hp, int shopLevel, int leaked, int assisted, int covered, int escaped, List<BondStatus> bonds, String strategist, int deployedCount, int goldenCount) {
            this(seat, name, isSelf, hp, shopLevel, leaked, assisted, covered, escaped, bonds, strategist, deployedCount, goldenCount, true, true, true);
        }
        SeatLeakRow(int seat, String name, boolean isSelf, int hp, int shopLevel, int leaked, int assisted, int covered, int escaped, List<BondStatus> bonds, String strategist, int deployedCount, int goldenCount, boolean leakKnown, boolean assistKnown, boolean escapeKnown) {
            this(seat, name, isSelf, hp, shopLevel, leaked, assisted, covered, escaped, bonds, strategist, deployedCount, goldenCount, leakKnown, assistKnown, escapeKnown, false);
        }
        SeatLeakRow(int seat, String name, boolean isSelf, int hp, int shopLevel, int leaked, int assisted, int covered, int escaped, List<BondStatus> bonds, String strategist, int deployedCount, int goldenCount, boolean leakKnown, boolean assistKnown, boolean escapeKnown, boolean bondsPending) {
            this.leakKnown = leakKnown;
            this.assistKnown = assistKnown;
            this.escapeKnown = escapeKnown;
            this.seat = seat;
            this.name = name;
            this.isSelf = isSelf;
            this.hp = hp;
            this.gameState = playerGameStates.getOrDefault(seat, -1);
            this.connState = playerConnStates.getOrDefault(seat, 0);
            this.eliminated = hp <= 0 && finishedBySeat.getOrDefault(seat, false);
            this.shopLevel = shopLevel;
            this.leaked = leaked;
            this.assisted = assisted;
            this.covered = covered;
            this.escaped = escaped;
            this.bonds = bonds != null ? bonds : Collections.<BondStatus>emptyList();
            this.bondsPending = bondsPending;
            this.strategist = strategist != null ? strategist : "";
            this.deployedCount = Math.max(0, deployedCount);
            this.goldenCount = Math.max(0, goldenCount);
        }
    }

    static final class LeakSnapshot {
        final int round; // 0 = cumulative
        final int totalLeaks;
        final int totalAssisted;
        final int totalEscaped;
        final List<SeatLeakRow> seats;
        final List<EnemyCount> enemies;
        LeakSnapshot(int round, int totalLeaks, int totalAssisted, int totalEscaped, List<SeatLeakRow> seats, List<EnemyCount> enemies) {
            this.round = round;
            this.totalLeaks = totalLeaks;
            this.totalAssisted = totalAssisted;
            this.totalEscaped = totalEscaped;
            this.seats = seats;
            this.enemies = enemies;
        }
    }

    static final class BossPlayerRow {
        final int rank;
        final int seat;
        final String name;
        final boolean isSelf;
        final int damage;
        final int dps;
        final int sharePct;
        final int bossHpPct;
        final boolean isLowerBound;
        BossPlayerRow(int rank, int seat, String name, boolean isSelf, int damage, int dps, int bossHpPct, int sharePct) {
            this(rank, seat, name, isSelf, damage, dps, bossHpPct, sharePct, false);
        }
        BossPlayerRow(int rank, int seat, String name, boolean isSelf, int damage, int dps, int bossHpPct, int sharePct, boolean isLowerBound) {
            this.isLowerBound = isLowerBound;
            this.rank = rank;
            this.seat = seat;
            this.name = name;
            this.isSelf = isSelf;
            this.damage = damage;
            this.dps = dps;
            this.sharePct = sharePct;
            this.bossHpPct = bossHpPct;
        }
    }

    static final class BossSnapshot {
        final String bossEnemyId;
        final String bossName;
        final int bossHp;
        final int bossMaxHp;
        final int hpPct;
        final int teamDamage;
        final int teamDps;
        final int elapsedSec;
        final List<BossPlayerRow> players;
        BossSnapshot(String bossEnemyId, String bossName, int bossHp, int bossMaxHp, int hpPct, int teamDamage, int teamDps, int elapsedSec, List<BossPlayerRow> players) {
            this.bossEnemyId = bossEnemyId;
            this.bossName = bossName;
            this.bossHp = bossHp;
            this.bossMaxHp = bossMaxHp;
            this.hpPct = hpPct;
            this.teamDamage = teamDamage;
            this.teamDps = teamDps;
            this.elapsedSec = elapsedSec;
            this.players = players;
        }
    }

    static final class EventLogEntry {
        final long seq;
        final long tsMs;
        final int round;
        final String kind; // match | assist | escape | leak | tier | boss
        final int actorSeat;
        final String actorName;
        final int targetSeat;
        final String targetName;
        final String enemyId;
        final String enemyName;
        final int count;
        final String detail;
        EventLogEntry(
            long seq, long tsMs, int round, String kind,
            int actorSeat, String actorName, int targetSeat, String targetName,
            String enemyId, String enemyName, int count, String detail
        ) {
            this.seq = seq;
            this.tsMs = tsMs;
            this.round = round;
            this.kind = kind;
            this.actorSeat = actorSeat;
            this.actorName = actorName;
            this.targetSeat = targetSeat;
            this.targetName = targetName;
            this.enemyId = enemyId;
            this.enemyName = enemyName;
            this.count = count;
            this.detail = detail;
        }
    }

    private static volatile long stateVersion;
    private static List<ShopGoodSnapshot> selfShopGoods = Collections.emptyList();
    private static boolean awaitingFreshShelf;

    static long getStateVersion() { return stateVersion; }

    static final class ShopGoodSnapshot {
        final int slot, price, identifier;
        final boolean purchased, isEquip;
        final String charId, chessId, name;
        final List<String> covenants;
        final boolean unavailable;

        ShopGoodSnapshot(int slot, int price, int identifier, boolean purchased, String charId, String chessId, String name, boolean isEquip) {
            this(slot, price, identifier, purchased, charId, chessId, name, isEquip, Collections.emptyList(), false);
        }

        ShopGoodSnapshot(int slot, int price, int identifier, boolean purchased, String charId, String chessId,
                String name, boolean isEquip, List<String> covenants, boolean unavailable) {
            this.slot = slot;
            this.price = price;
            this.identifier = identifier;
            this.purchased = purchased;
            this.charId = charId;
            this.chessId = chessId;
            this.name = name;
            this.isEquip = isEquip;
            this.covenants = covenants;
            this.unavailable = unavailable;
        }
    }

    enum OverlayPresence { NORMAL, SUSPECT, EXITED }

    // 节流前只观察离局、重连和货架所需的字段，不提前汇总波次、漏兜和首领。
    static class OverlayFrame {
        final OverlayPresence presence;
        final int matchId;
        final int selfBoardVersion;
        final String modeId;
        final List<ShopGoodSnapshot> selfShopGoods;
        final long stateVersion;
        final boolean vpnRunning;
        final int currentRound;
        final String phase;
        final int selfSeat;
        final int selfHp;
        final EventLogEntry latestLog;

        OverlayFrame(boolean running, int round, String phase, int seat, int hp, String mode,
                     List<ShopGoodSnapshot> goods, EventLogEntry latestLog, long version, int matchId,
                     OverlayPresence presence, int selfBoardVersion) {
            this.matchId = matchId;
            this.presence = presence;
            this.selfBoardVersion = selfBoardVersion;
            vpnRunning = running;
            currentRound = round;
            this.phase = phase;
            selfSeat = seat;
            selfHp = hp;
            modeId = mode;
            selfShopGoods = goods;
            this.latestLog = latestLog;
            stateVersion = version;
        }

        boolean confirmedExit() {
            return vpnRunning && (presence == OverlayPresence.EXITED || "idle".equals(phase) || "lobby".equals(phase)
                || "end".equals(phase) || "result".equals(phase));
        }

        boolean inMatch() {
            return vpnRunning && currentRound > 0 && presence == OverlayPresence.NORMAL && !confirmedExit();
        }
    }

    static final class TelemetrySnapshot extends OverlayFrame {
        final Map<String, Integer> selfOwnedCounts;
        final Set<String> selfGoldenNames;
        final Set<String> bannedCovenants;
        final int banCount;
        final int forecastRound;
        final List<EnemyCount> forecastEnemies;
        final List<RoundWave> nextTwoWaves;
        final List<RoundWave> allWaves;
        final boolean activeRoundHasLeaks;
        final LeakSnapshot cumulativeLeak;
        final LeakSnapshot currentRoundLeak;
        final BossSnapshot boss;
        final List<EventLogEntry> recentLogs;
        TelemetrySnapshot(
            boolean vpnRunning, int currentRound, String phase, int selfSeat, int selfHp, int banCount,
            int forecastRound, List<EnemyCount> forecastEnemies, List<RoundWave> nextTwoWaves, List<RoundWave> allWaves, boolean activeRoundHasLeaks,
            LeakSnapshot cumulativeLeak, LeakSnapshot currentRoundLeak, BossSnapshot boss,
            List<EventLogEntry> recentLogs
        ) {
            this(vpnRunning, currentRound, phase, selfSeat, selfHp, banCount, forecastRound, forecastEnemies,
                nextTwoWaves, allWaves, activeRoundHasLeaks, cumulativeLeak, currentRoundLeak, boss, recentLogs,
                "", Collections.emptyList(), Collections.emptyMap(), Collections.emptySet(), 0L);
        }

        TelemetrySnapshot(
            boolean vpnRunning, int currentRound, String phase, int selfSeat, int selfHp, int banCount,
            int forecastRound, List<EnemyCount> forecastEnemies, List<RoundWave> nextTwoWaves, List<RoundWave> allWaves, boolean activeRoundHasLeaks,
            LeakSnapshot cumulativeLeak, LeakSnapshot currentRoundLeak, BossSnapshot boss,
            List<EventLogEntry> recentLogs, String modeId, List<ShopGoodSnapshot> goods,
            Map<String, Integer> owned, Set<String> golden, long stateVersion
        ) {
            this(new OverlayFrame(vpnRunning, currentRound, phase, selfSeat, selfHp, modeId, goods,
                    recentLogs == null || recentLogs.isEmpty() ? null : recentLogs.get(0), stateVersion, 0, OverlayPresence.NORMAL, 0),
                banCount, forecastRound, forecastEnemies, nextTwoWaves, allWaves, activeRoundHasLeaks,
                cumulativeLeak, currentRoundLeak, boss, recentLogs, owned, golden, Collections.emptyList());
        }

        private TelemetrySnapshot(
            OverlayFrame frame, int banCount, int forecastRound, List<EnemyCount> forecastEnemies,
            List<RoundWave> nextTwoWaves, List<RoundWave> allWaves, boolean activeRoundHasLeaks,
            LeakSnapshot cumulativeLeak, LeakSnapshot currentRoundLeak, BossSnapshot boss,
            List<EventLogEntry> recentLogs, Map<String, Integer> owned, Set<String> golden, List<String> bannedCovenants
        ) {
            super(frame.vpnRunning, frame.currentRound, frame.phase, frame.selfSeat, frame.selfHp, frame.modeId,
                Collections.unmodifiableList(new ArrayList<>(frame.selfShopGoods)), frame.latestLog,
                frame.stateVersion, frame.matchId, frame.presence, frame.selfBoardVersion);
            this.selfOwnedCounts = Collections.unmodifiableMap(new HashMap<>(owned));
            this.selfGoldenNames = Collections.unmodifiableSet(new HashSet<>(golden));
            this.bannedCovenants = bannedCovenants.isEmpty() ? Collections.emptySet()
                    : Collections.unmodifiableSet(new HashSet<>(bannedCovenants));
            this.banCount = banCount;
            this.forecastRound = forecastRound;
            this.forecastEnemies = forecastEnemies;
            this.nextTwoWaves = nextTwoWaves != null ? nextTwoWaves : Collections.<RoundWave>emptyList();
            this.allWaves = allWaves;
            this.activeRoundHasLeaks = activeRoundHasLeaks;
            this.cumulativeLeak = cumulativeLeak;
            this.currentRoundLeak = currentRoundLeak;
            this.boss = boss;
            this.recentLogs = recentLogs != null ? recentLogs : Collections.<EventLogEntry>emptyList();
        }

        // 仅给悬浮窗退回待机态，归档和复盘继续读取完整战报。
        TelemetrySnapshot standby() {
            return new TelemetrySnapshot(vpnRunning, 0, "idle", 0, -1, -1,
                0, Collections.emptyList(), Collections.emptyList(), Collections.emptyList(), false,
                null, null, null, Collections.emptyList(), "", Collections.emptyList(),
                Collections.emptyMap(), Collections.emptySet(), stateVersion);
        }
    }

    private static final class HelpKillRecord {
        int killerUid;
        int attackerInstId;
        int damageSrc;
        int ownerUid;
        String enemyId = "";
        boolean isSpecial;
    }

    private static final class SeatBoardSnapshot {
        int shopLevel;
        final Map<Integer, Integer> pieces = new LinkedHashMap<>();
        final Map<Integer, List<Integer>> pieceEquips = new HashMap<>();
        final Map<Integer, Integer> equipInstToIdent = new HashMap<>();
        final Map<Integer, Integer> positions = new HashMap<>();
        final Map<Integer, int[]> posMeta = new HashMap<>();
        List<BondStatus> bonds = Collections.emptyList();
    }

    private static final class SelfPeakSummary {
        final JSONArray selfOperatorPeaks;
        final Map<String, int[]> peaksByChar;
        final Map<String, int[]> peaksByName;
        final Map<Integer, int[]> peaksByInst;
        SelfPeakSummary(
            JSONArray selfOperatorPeaks,
            Map<String, int[]> peaksByChar,
            Map<String, int[]> peaksByName,
            Map<Integer, int[]> peaksByInst
        ) {
            this.selfOperatorPeaks = selfOperatorPeaks;
            this.peaksByChar = peaksByChar;
            this.peaksByName = peaksByName;
            this.peaksByInst = peaksByInst;
        }
    }

    private static final Map<String, String> COVENANT_NAME_TO_BOND_ID = buildCovenantNameToBondId();
    private static final Map<String, String> STRATEGIST_NAMES = buildStrategistNames();

    private static Map<String, String> buildCovenantNameToBondId() {
        String[] ids = {
            "yanShip", "sargonShip", "victoriaShip", "kjeragShip", "egirShip",
            "siracusaShip", "kazimierzShip", "ursusShip", "iberiaShip", "lethaniaShip",
            "preciShip", "swiftShip", "skillfulShip", "steadShip", "deputShip",
            "visiShip", "miraShip", "investShip", "raidShip", "indomShip",
            "maniShip", "emptyShip", "soloShip", "suntShip", "docShip", "arcaneShip"
        };
        Map<String, String> map = new HashMap<>();
        for (String id : ids) {
            String cn = StrongholdEnemyCatalog.covenantName(id);
            if (cn != null && !cn.isEmpty()) map.put(cn, id);
        }
        return Collections.unmodifiableMap(map);
    }

    private static String bondIdForCovenantName(String cn) {
        if (cn == null || cn.isEmpty()) return "";
        String id = COVENANT_NAME_TO_BOND_ID.get(cn);
        return id != null ? id : "";
    }

    private static Map<String, String> buildStrategistNames() {
        Map<String, String> m = new HashMap<>();
        m.put("band_kalts", "凯尔希"); m.put("band_logos", "逻各斯"); m.put("band_agoat", "艾雅法拉");
        m.put("band_mechan", "Mechanist"); m.put("band_duyaoy", "杜遥夜"); m.put("band_jesca", "杰西卡");
        m.put("band_zumama", "森蚺"); m.put("band_lisa", "铃兰"); m.put("band_bison", "拜松");
        m.put("band_silent", "赫默"); m.put("band_closure", "可露希尔"); m.put("band_lin", "林");
        m.put("band_swire", "诗怀雅"); m.put("band_amiya", "阿米娅"); m.put("aceffect_band_22", "阿米娅·众志合一");
        m.put("aceffect_band_7", "歌利亚·坚不可摧"); m.put("aceffect_band_8", "老鲤·得闲饮茶");
        m.put("aceffect_band_9", "克莱门莎·崇高牺牲"); m.put("aceffect_band_10", "大帝·加急调派");
        m.put("aceffect_band_11", "卡莱莎·食腐之蝶"); m.put("aceffect_band_12", "陈·以己之长");
        m.put("aceffect_band_13", "“变形者集群”·变形同构"); m.put("aceffect_band_14", "Pith·优等生");
        m.put("aceffect_band_15", "坎诺特·利滚利"); m.put("aceffect_band_16", "鸭爵·“神秘顾客”");
        m.put("aceffect_band_17", "伊奥莱塔·罗素·统御号令"); m.put("aceffect_band_18", "杰西卡·集结指示");
        m.put("aceffect_band_19", "芬·协力共进"); m.put("aceffect_band_20", "玛恩纳·业务指标");
        m.put("aceffect_band_29", "佩佩·博学多通"); m.put("aceffect_band_30", "哈洛德·人才盲盒");
        m.put("aceffect_band_31", "华法琳·重点监护"); m.put("aceffect_band_37", "桑葚·药枚实验");
        m.put("aceffect_band_53", "琳琅诗怀雅·最佳品味"); m.put("aceffect_band_61", "Touch·外勤医疗");
        m.put("aceffect_band_62", "焰尾·骑士团长"); m.put("aceffect_band_65", "裁度·量体裁衣");
        m.put("aceffect_band_66", "洛洛·自发制造"); m.put("aceffect_band_67", "歌蕾蒂娅·猎人战法");
        m.put("aceffect_band_69", "娜仁图亚·沙洲梦魇"); m.put("aceffect_band_70", "车尔尼·流动乐章");
        m.put("aceffect_band_71", "怒潮凛冬·无惧风雪"); m.put("aceffect_band_72", "“追随者们”·好多委托！");
        m.put("aceffect_band_73", "天空盒·内部货源"); m.put("aceffect_band_74", "雅拉·人才锁定");
        m.put("aceffect_band_75", "拜松·打包速递"); m.put("aceffect_band_76", "复奏·二重奏");
        m.put("aceffect_band_77", "奥达·全力熔铸"); m.put("aceffect_band_78", "Mechanist·精巧设计");
        m.put("aceffect_band_79", "杜遥夜·广交豪杰"); m.put("aceffect_band_80", "小贾斯汀·私募基金");
        m.put("aceffect_band_81", "休露丝·雪域礼赠"); m.put("aceffect_band_82", "贾维·团伙行动");
        m.put("aceffect_band_83", "望·黑白相易"); m.put("aceffect_band_84", "引星棘刺·出航时刻");
        m.put("aceffect_band_86", "布丁·电气化！"); m.put("aceffect_band_87", "坚雷·正直教官");
        m.put("aceffect_band_88", "但书·条文修正"); m.put("aceffect_band_90", "苏苏洛·强制休整");
        m.put("aceffect_band_91", "Misery·消解空间"); m.put("aceffect_band_92", "风丸·纸片替身");
        m.put("aceffect_band_93", "信仰搅拌机·献身护卫"); m.put("aceffect_band_96", "夕·幻画为真");
        m.put("aceffect_band_97", "铃兰·御守之力"); m.put("aceffect_band_98", "巫恋·替身娃娃");
        m.put("aceffect_band_99", "缪尔赛思·至纯凝结"); m.put("aceffect_band_100", "寻宝人·宝藏探机");
        m.put("aceffect_band_101", "百炼嘉维尔·意志鼓舞"); m.put("aceffect_band_102", "大嘴莫布·全场聚焦");
        m.put("aceffect_band_103", "森蚺·暴躁铁皮"); m.put("aceffect_band_104", "耶拉·不融信念");
        m.put("aceffect_band_105", "三船光平·东之极道"); m.put("aceffect_band_106", "渡桥·专享情报");
        m.put("aceffect_band_107", "妮芙·溃心领域"); m.put("aceffect_band_111", "昆图斯·不稳定要素");
        return Collections.unmodifiableMap(m);
    }

    private static String resolveStrategistName(String skillId) {
        if (skillId == null) return "";
        String clean = skillId.trim();
        if (clean.isEmpty()) return "";
        String dynamic = StrongholdEnemyCatalog.strategistName(clean);
        if (!dynamic.isEmpty()) return dynamic;
        String exact = STRATEGIST_NAMES.get(clean);
        if (exact != null) return exact;
        String lower = clean.toLowerCase(java.util.Locale.ROOT);
        if (lower.startsWith("aceffect_band_")) {
            String suffix = lower.substring("aceffect_band_".length());
            boolean allDigits = !suffix.isEmpty();
            for (int i = 0; i < suffix.length(); i++) {
                if (!Character.isDigit(suffix.charAt(i))) { allDigits = false; break; }
            }
            if (allDigits) return "策略家 #" + suffix;
        }
        return clean;
    }

    private static int parseTierFromChessId(String chessId) {
        if (chessId == null || chessId.isEmpty()) return 0;
        String rest = null;
        if (chessId.startsWith("chess_char_")) rest = chessId.substring("chess_char_".length());
        else if (chessId.startsWith("chess_item_")) rest = chessId.substring("chess_item_".length());
        if (rest == null || rest.isEmpty()) return 0;
        int sep = rest.indexOf('_');
        String num = sep > 0 ? rest.substring(0, sep) : rest;
        try {
            int t = Integer.parseInt(num);
            return (t >= 1 && t <= 6) ? t : 0;
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private static String stripChessGrade(String chessId) {
        if (chessId == null) return "";
        String clean = chessId.trim();
        if (clean.endsWith("_a") || clean.endsWith("_b")) {
            return clean.substring(0, clean.length() - 2);
        }
        return clean;
    }

    private static final class RoundLeakRecord {
        final int[] leakedBySeat = new int[5];
        final int[] assistedBySeat = new int[5];
        final int[] coveredForSeat = new int[5];
        final int[] escapedBySeat = new int[5];
        final int[] hpCostBySeat = new int[5];
        final int[] skippedHpCostBySeat = new int[5];
        boolean helpSettled = false;
        boolean helpSkipped = false;
        boolean hasEscapedReported = false;
        // 311 独立于协防名单保存，-1 表示未收到，0 是明确结算。席位确认后再按席读取。
        int selfLeaksRaw = -1;
        final Set<String> selfLeakKeys = new HashSet<>();
        final Set<String> selfEscapes = new HashSet<>(), helpEscapes = new HashSet<>();
        final Map<String, Integer> escapeOwners = new HashMap<>();
        final Map<String, String> escapeEnemyIds = new LinkedHashMap<>();
        final Map<String, Boolean> escapeSpecial = new HashMap<>();
        final Map<Integer, Integer> killOperators = new HashMap<>();
        final Map<Integer, int[]> charStatus = new HashMap<>(), charInfo = new HashMap<>();
        final Set<String> seenHelpKillKeys = new HashSet<>();
        final Map<String, HelpKillRecord> helpKillRecords = new LinkedHashMap<>();

        boolean hasHelpEvidence() {
            return hasEscapedReported || helpSettled || !seenHelpKillKeys.isEmpty() || !helpEscapes.isEmpty();
        }

        int leaksFor(int seat, boolean skipped) {
            if (seat == selfSeat && selfLeaksRaw >= 0) return selfLeaksRaw;
            int observed = seat == selfSeat ? Math.max(leakedBySeat[seat], selfEscapes.size()) : leakedBySeat[seat];
            if (observed > 0 || !skipped) return observed;
            // 仅明确跳过协防且无直接记录时估算，绝不写回结算或协防名单。
            return Math.min(skippedHpCostBySeat[seat], 10);
        }
    }

    private static final class BossHitKey {
        final int player, attacker, source;

        BossHitKey(int player, int attacker, int source) {
            this.player = player;
            this.attacker = attacker;
            this.source = source;
        }

        @Override public int hashCode() { return (player * 31 + attacker) * 31 + source; }

        @Override public boolean equals(Object other) {
            if (!(other instanceof BossHitKey)) return false;
            BossHitKey key = (BossHitKey) other;
            return player == key.player && attacker == key.attacker && source == key.source;
        }
    }

    private static final class BossTimeline {
        // 百分之一秒。原始桶只用于起点校正和击破裁剪，不进入战报。
        static final long[] ZERO = {0, 0};
        final List<long[]> raw = new ArrayList<>();
        final List<long[]> points = new ArrayList<>();
        final Set<Long> gaps = new HashSet<>();
        boolean interrupted;
        long segmentStart = -100;
        long origin, peakTime, anchorLeft, anchorRight;
        long peak = -1;

        void align(long start, long kill) {
            boolean trim = kill > 0 && !raw.isEmpty() && raw.get(raw.size() - 1)[0] > kill;
            if (!trim && start == origin) return;
            if (trim) raw.removeIf(p -> p[0] > kill);
            if (trim) gaps.removeIf(t -> t > kill);
            if (raw.isEmpty()) interrupted = false;
            origin = start;
            points.clear();
            peak = -1;
            segmentStart = -100;
            for (long[] point : raw) sample(point[0], point[1], false);
        }

        void interrupt() {
            interrupted = !raw.isEmpty();
        }

        void observe(long time, long total, boolean confirmed) {
            if (interrupted) {
                long[] last = raw.get(raw.size() - 1);
                if (!confirmed || time <= last[0] || total < last[1]) return;
                if (time - last[0] > 10) gaps.add(time);
                interrupted = false;
            }
            long lastTime = raw.isEmpty() ? -1 : raw.get(raw.size() - 1)[0];
            if (lastTime >= 0 && !(lastTime == 0 && time > 0) && time / 10 <= lastTime / 10) {
                long[] last = raw.get(raw.size() - 1);
                if (total <= last[1]) return;
                time = last[0];
                last[1] = total;
            } else raw.add(new long[]{time, total});
            sample(time, total, false);
        }

        static long rate(long[] point, long[] a, long[] b) {
            long start = point[0] - 100;
            double base = start > a[0] ? a[1] + (b[1] - a[1]) * (double)(start - a[0]) / (b[0] - a[0]) : a[1];
            return Math.round(Math.max(0, point[1] - base) * 10);
        }

        boolean canSkip(int i) {
            // 只检查左沿落在两邻点之间的窗口，避免插值出更高或更早的假峰。
            long[] a = points.get(i - 1), b = points.get(i + 1);
            for (int j = i + 1; j < points.size(); j++) {
                long[] p = points.get(j);
                if (p[0] - 100 >= b[0]) break;
                if (p[0] - 100 > a[0]) {
                    long value = rate(p, a, b);
                    if (value > peak || (value == peak && p[0] < peakTime)) return false;
                }
            }
            return true;
        }

        void sample(long time, long total, boolean settlement) {
            boolean gap = gaps.contains(time);
            if (origin > 0 && time > 0) time = Math.max(10, time - origin);
            if (gap) segmentStart = time;
            long lastTime = points.isEmpty() ? -1 : points.get(points.size() - 1)[0];
            boolean replace = lastTime >= 0 && !(lastTime == 0 && time > 0) && time / 10 == lastTime / 10;
            if (replace) {
                long[] previous = points.get(points.size() - 1);
                time = previous[0];
                total = Math.max(previous[1], total);
            }
            long[] point = {time, total};
            // 首秒不放大；其后在左沿两端的原始桶之间插值。
            int index = replace ? points.size() - 1 : points.size();
            int left = index - 1;
            while (left >= 0 && points.get(left)[0] > Math.max(0, time - 100)) left--;
            long[] a = left < 0 ? ZERO : points.get(left), b = left + 1 < index ? points.get(left + 1) : point;
            long value = time > 0 && time - 100 >= segmentStart ? rate(point, a, b) : -1;
            if (value > peak) {
                if (settlement) return;
                peak = value;
                peakTime = time;
                anchorLeft = a[0];
                anchorRight = b[0];
            }
            if (replace) points.set(index, point);
            else points.add(point);
            if (points.size() > 900) {
                List<long[]> kept = new ArrayList<>();
                kept.add(points.get(0));
                for (int i = 1; i < left; i++) {
                    long[] p = points.get(i);
                    if (kept.get(kept.size() - 1) != points.get(i - 1) || p[0] == peakTime
                            || p[0] == anchorLeft || p[0] == anchorRight || gaps.contains(p[0] + origin)
                            || gaps.contains(points.get(i + 1)[0] + origin) || !canSkip(i)) kept.add(p);
                }
                kept.addAll(points.subList(left, points.size()));
                points.clear();
                points.addAll(kept);
            }
        }

        void putPeak(JSONObject row) throws org.json.JSONException {
            if (peak >= 0) row.put("peak_dps", (peak + 5) / 10).put("peak_dps_sec", peakTime / 100.0);
        }
    }

    private static final class BossFrames {
        Integer liveHp, countdown, cleared;
        long countdownOrder = Long.MIN_VALUE, rankOrder = Long.MIN_VALUE;
        int maxStepSeq;
        int zeroDamageSeq;
        int preCombatMaxSeq;
        int combatStartSeq;
        int killSeq;
        long liveHpOrder = Long.MIN_VALUE;
        final Set<Integer> observedStepSeqs = new HashSet<>();
        final Set<Integer> uplinkSeqs = new HashSet<>();
        final Set<String> hitFrames = new HashSet<>();
        final Map<Integer, Set<Integer>> acks = new HashMap<>();
        final Map<Integer, Integer> uplink = new HashMap<>();
        final Map<BossHitKey, Long> hits = new LinkedHashMap<>();
        final BossTimeline timeline = new BossTimeline();
        List<Integer> official = Collections.emptyList();

        void notePreCombat(int seq) {
            if (seq <= 0 || seq > 36000) return;
            if (zeroDamageSeq == 0 || seq < zeroDamageSeq) zeroDamageSeq = seq;
            if (combatStartSeq == 0 || seq < combatStartSeq) {
                if (seq > preCombatMaxSeq) preCombatMaxSeq = seq;
            }
        }

        void noteCombatDamage(int seq) {
            if (seq <= 0 || seq > 36000) return;
            if (combatStartSeq == 0 || seq < combatStartSeq) {
                combatStartSeq = seq;
                if (preCombatMaxSeq >= seq) {
                    preCombatMaxSeq = 0;
                }
            }
        }

        void noteKill(int seq) {
            if (seq <= 0 || seq > 36000) return;
            if (killSeq == 0 || seq < killSeq) killSeq = seq;
        }

        int originSeq() {
            if (zeroDamageSeq == 0 || zeroDamageSeq > combatStartSeq) return 0;
            return preCombatMaxSeq > 0 && preCombatMaxSeq < combatStartSeq
                ? Math.max(combatStartSeq - 15, preCombatMaxSeq) : combatStartSeq - 1;
        }

        int endSeq() {
            return killSeq > 0 ? Math.max(killSeq, combatStartSeq) : maxStepSeq;
        }

        double combatDurationSec() {
            if (maxStepSeq <= 0) return -1.0;
            if (zeroDamageSeq > 0 && combatStartSeq == 0) return 0.0;
            return Math.max(1.0, (endSeq() - originSeq()) / 10.0);
        }

        void noteProgress(long now, boolean ranked, int downlinkSeq) {
            long rank = 0, sent = 0, runtime = 0;
            for (int i = 2; i < official.size(); i += 3) rank += official.get(i);
            for (int damage : uplink.values()) sent += damage;
            for (int damage : bossDamageBySeat.values()) runtime += damage;
            long dealt = liveHp != null && bossMaxHp > 0 ? bossMaxHp - liveHp : 0;
            long total = Math.max(Math.max(rank, sent), Math.max(runtime, dealt));
            List<long[]> raw = timeline.raw;
            timeline.align(originSeq() * 10L, killSeq * 10L);
            // 已知血池只认当步余血；局部榜和未来 341 都不能改写恢复点。
            boolean confirmed = downlinkSeq > 0 && downlinkSeq <= 36000 && (killSeq == 0 || downlinkSeq <= killSeq)
                && (bossMaxHp > 0 ? !ranked : ranked);
            if (confirmed) total = ranked ? rank : dealt;
            if (killSeq > 0 && maxStepSeq > killSeq) {
                if (ranked && (rankOrder >> 32) > killSeq) {
                    // 结算榜仅补正累计值，不参与击破前的峰值竞争。
                    if (!timeline.points.isEmpty() && rank > timeline.points.get(timeline.points.size() - 1)[1])
                        timeline.sample(killSeq * 10L, rank, true);
                    return;
                }
                total = dealt;
            }
            if (total <= 0 || (killSeq > 0 && !raw.isEmpty() && total <= raw.get(raw.size() - 1)[1])) return;
            if (bossCombatStartMs == 0) bossCombatStartMs = now;
            int step = confirmed ? downlinkSeq : killSeq > 0 ? killSeq : maxStepSeq;
            long end = bossCombatEndMs > 0 ? bossCombatEndMs : now;
            long time = step > 0 ? step * 10L : Math.round(Math.max(0L, end - bossCombatStartMs) / 10.0);
            timeline.observe(time, total, confirmed);
        }

        void putTimeline(JSONObject row) throws org.json.JSONException {
            timeline.align(originSeq() * 10L, killSeq * 10L);
            if (timeline.points.isEmpty() || timeline.points.get(timeline.points.size() - 1)[0] == 0) return;
            JSONArray result = new JSONArray();
            JSONArray gaps = new JSONArray();
            for (long[] point : timeline.points) {
                result.put(new JSONArray().put(point[0] / 100.0).put(point[1]));
                if (timeline.gaps.contains(point[0] + timeline.origin)) gaps.put(point[0] / 100.0);
            }
            if (gaps.length() > 0) row.put("boss_gaps", gaps);
            row.put("boss_timeline", result);
            timeline.putPeak(row);
        }
    }

    private static BossFrames bossFrames = new BossFrames();
    private static final Map<Integer, JSONObject> previousBossReports = new HashMap<>();
    private static final Map<Boolean, Map<Integer, List<Integer>>> bossGroups = new HashMap<>();
    private static final Map<Integer, Integer> streakBySeat = new HashMap<>();
    private static final Map<Integer, Map<Integer, Integer>> positions = new HashMap<>(), pieceIds = new HashMap<>();
    private static final Map<Integer, Map<Integer, int[]>> posMeta = new HashMap<>();
    private static final Map<Integer, Map<Integer, List<Integer>>> pieceEquipsBySeat = new HashMap<>();
    private static final Map<Integer, Map<Integer, Integer>> equipInstToIdentBySeat = new HashMap<>();
    private static final Map<Integer, String> skillIdBySeat = new HashMap<>();
    private static final Map<Integer, Map<Integer, Integer>> pieceHistoryBySeat = new HashMap<>();
    private static final Map<Integer, Map<Integer, int[]>> selfBattlePeaksByRound = new HashMap<>();
    private static final Map<Integer, Map<Integer, SeatBoardSnapshot>> roundLineupSnapshots = new LinkedHashMap<>();
    private static final Map<Integer, List<StrongholdWireDecoder.SquadSlot>> squadSlotsBySeat = new HashMap<>();
    private static volatile boolean running = false;
    private static boolean sessionFresh;
    private static String status = "idle";
    private static String message = "未开启本机抓包（开启后可自动 Ban 选并实时显示出怪图标、4人漏兜与 Boss DPS）";
    private static int packetCount = 0;
    private static int messageCount = 0;
    private static long lastUpdateAt = 0;
    static final int PREP_TRACE_MAX_FRAMES = 800;
    private static JSONArray prepTrace = new JSONArray();
    private static boolean prepTraceTruncated;
    private static long traceStartMs, traceLastMs;
    private static String lastTraceSignature;
    private static int prevTraceMatchSerial, confirmedPhaseRound;
    private static String prevPrepTraceJson = "{}";
    private static List<int[]> traceGoods = Collections.emptyList();
    private static Map<Integer, Integer> traceTraps = Collections.emptyMap();
    private static List<String> traceRawBonds = Collections.emptyList();
    private static int traceRefreshSeq, traceGoodsType, traceSpecialRefresh;

    private static int matchSerial = 0;
    private static int lastMatchSerial = 0;
    // Stable across drawer recreation, WebView reloads, hour boundaries and seat changes.
    private static String careerMatchKey = "";

    private static final List<JSONObject> broadcastMilestones = new ArrayList<>();
    private static int currentRound = 0;
    private static String phase = "idle";
    private static int selfSeat = 0;
    private static int selfBoardVersion;
    private static OverlayPresence overlayPresence = OverlayPresence.NORMAL;
    private static int stageSeed = 0;
    private static String stageId = "";
    private static String bossIdRaw = "";
    private static String hiddenBossIdRaw = "";
    private static final Map<Boolean, String> bossPlanIdByHidden = new HashMap<>();
    private static int bossHp = -1;
    private static int bossMaxHp = 0;
    private static boolean bossDefeated;
    private static final Set<Integer> defeatedBossRounds = new java.util.TreeSet<>();
    private static int bossRoundNumber;
    private static final Map<Integer, Integer> bossMilestonePctBySeat = new HashMap<>();
    private static long bossStartMs = 0;
    private static long bossLastMs = 0;
    private static long bossCombatStartMs = 0;
    private static long bossCombatEndMs = 0;

    private static final Map<Integer, String> playerNames = new HashMap<>();
    private static final Map<Integer, Integer> hpBySeat = new HashMap<>();
    private static final Map<Integer, Integer> shopLevelBySeat = new HashMap<>();
    private static final Map<Integer, Integer> bossDamageBySeat = new HashMap<>();
    private static final Map<Integer, Map<String, List<String>>> squadBondsBySeat = new HashMap<>();
    private static final Map<Integer, List<BondStatus>> activeBondsBySeat = new HashMap<>();
    private static final List<String> bannedCovenants = new ArrayList<>();
    private static boolean bansConfirmed = false;
    private static final int MAX_LOG_ENTRIES = 240;
    private static final Map<Integer, LinkedHashMap<String, Integer>> spawnPlanByRound = new LinkedHashMap<>();
    private static List<StrongholdWireDecoder.SpawnPreview> ambiguousSpawnPreviews;
    private static final Map<Integer, RoundLeakRecord> leaksByRound = new LinkedHashMap<>();
    private static final List<EventLogEntry> eventLogs = new ArrayList<>();
    private static final Set<String> seenEventLogKeys = new HashSet<>();
    private static long logSeq = 0;

    private BattleCaptureState() {}

    static synchronized boolean isRunning() { return running; }
    static synchronized boolean isBansConfirmed() { return bansConfirmed; }
    static synchronized boolean hasSeatData(int seat) {
        return selfSeat == seat || playerNames.containsKey(seat) || hpBySeat.containsKey(seat)
            || shopLevelBySeat.containsKey(seat) || activeBondsBySeat.containsKey(seat);
    }
    static synchronized String playerName(int seat) { return playerNames.getOrDefault(seat, ""); }
    static synchronized int getCurrentRound() { return currentRound; }
    static synchronized long getLogSeq() { return logSeq; }
    static synchronized List<EventLogEntry> getRecentLogs(int limit) {
        int n = Math.min(Math.max(0, limit), eventLogs.size());
        if (n == 0) return Collections.emptyList();
        List<EventLogEntry> out = new ArrayList<>(n);
        for (int i = eventLogs.size() - 1; i >= eventLogs.size() - n; i--) {
            out.add(eventLogs.get(i));
        }
        return out;
    }

    private static void appendLog(
        String dedupKey, long tsMs, int round, String kind,
        int actorSeat, int targetSeat, String enemyId, int count, String detail
    ) {
        if (dedupKey != null && !dedupKey.isEmpty() && !seenEventLogKeys.add(dedupKey)) {
            return;
        }
        String aName = actorSeat >= 1 && actorSeat <= 4 ? seatLabel(actorSeat) : "";
        String tName = targetSeat >= 1 && targetSeat <= 4 ? seatLabel(targetSeat) : "";
        String eId = enemyId != null ? enemyId : "";
        String eName = !eId.isEmpty() ? StrongholdEnemyCatalog.enemyName(eId) : "";
        eventLogs.add(new EventLogEntry(
            ++logSeq, tsMs, Math.max(0, round), kind,
            actorSeat, aName, targetSeat, tName,
            eId, eName, Math.max(0, count), detail != null ? detail : ""
        ));
        if (eventLogs.size() > MAX_LOG_ENTRIES) {
            eventLogs.remove(0);
        }
    }
    static synchronized List<String> getBannedCovenantsSnapshot() {
        return Collections.unmodifiableList(new ArrayList<>(bannedCovenants));
    }

    static synchronized String currentStatus() { return status; }
    static synchronized String currentMessage() { return message; }

    static synchronized void setStatus(boolean active, String nextStatus, String detail) {
        stateVersion++;
        if (!active || !running) {
            sessionFresh = false;
            ledger.interrupt();
            bossFrames.timeline.interrupt();
            // OverlayFrameState retains these exact entries until a new live shelf arrives.
            awaitingFreshShelf = true;
        }
        running = active;
        status = nextStatus;
        message = detail != null ? detail : "";
        lastUpdateAt = System.currentTimeMillis();
        pushToOverlay();
    }

    private static final Map<Integer, Integer> playerGameStates = new HashMap<>(), playerConnStates = new HashMap<>();
    private static final Map<Integer, Boolean> finishedBySeat = new HashMap<>();
    private static final Map<Integer, Integer> eliminatedAt = new HashMap<>();
    private static final Map<Integer, Integer> runtimeHp = new HashMap<>();
    private static final Map<Integer, int[]> reminders = new HashMap<>();
    private static final Map<Integer, String> reminderSkills = new HashMap<>();
    private static final Map<String, List<Integer>> rawBans = new LinkedHashMap<>();
    private static final List<String> bannedIds = new ArrayList<>();
    // 802 is shared by the team. Only this source can outlive a change of the local seat.
    private static final Map<String, List<Integer>> teamBans = new LinkedHashMap<>();
    private static final List<String> teamBanIds = new ArrayList<>();
    private static StrongholdWireDecoder.Event pendingTeam;
    private static int pendingTeamSeed, pendingTeamSerial;
    private static String modeId = "";
    private static RoundLedger ledger = new RoundLedger();
    private static long prepForceEndTs;
    private static int prepRound, validRounds;
    private static final List<PrepFrame> prepHistory = new ArrayList<>();
    private static Pace[] pace = newPace();

    private static class Pace {
        long solo, elapsed;
        int last, timeout, cancel, rounds;
    }

    private static Pace[] newPace() {
        return new Pace[] {null, new Pace(), new Pace(), new Pace(), new Pace()};
    }

    private static class PrepFrame {
        final long time;
        final int[] states = {-1,-1,-1,-1,-1};
        final boolean[] online = new boolean[5], alive = new boolean[5];
        PrepFrame(long time) {
            this.time = time;
            for (int s = 1; s <= 4; s++) {
                states[s] = playerGameStates.getOrDefault(s, -1);
                online[s] = playerConnStates.getOrDefault(s, 0) == 1;
                alive[s] = runtimeHp.containsKey(s) && !(runtimeHp.get(s) <= 0 && finishedBySeat.getOrDefault(s, false));
            }
        }
    }

    private static void recordPrep(long now) {
        if (prepRound == 0) return;
        PrepFrame f = new PrepFrame(now);
        if (!prepHistory.isEmpty()) {
            PrepFrame p = prepHistory.get(prepHistory.size()-1);
            if (java.util.Arrays.equals(p.states, f.states) && java.util.Arrays.equals(p.online, f.online)
                    && java.util.Arrays.equals(p.alive, f.alive)) return;
        }
        prepHistory.add(f);
    }

    private static void closePrep(long end) {
        if (prepHistory.isEmpty()) return;
        long start = prepHistory.get(0).time;
        long duration = end - start;
        if (duration < 1000) return;
        long[] ready = new long[5];
        int last = 0;
        for (int i = 0; i < prepHistory.size(); i++) {
            PrepFrame f = prepHistory.get(i);
            int alive = 0, unready = 0, waiting = 0;
            for (int s = 1; s <= 4; s++) {
                if (f.alive[s]) {
                    alive++;
                    if (f.states[s] != 3) { unready++; waiting = s; }
                }
                if (i == 0) continue;
                int old = prepHistory.get(i-1).states[s];
                if (old == 3 && f.states[s] == 2) { pace[s].cancel++; ready[s] = 0; }
                if (old >= 0 && old != 3 && f.states[s] == 3) { ready[s] = f.time - start; last = s; }
            }
            long stop = i+1 < prepHistory.size() ? prepHistory.get(i+1).time : end;
            if (alive >= 2 && unready == 1 && f.online[waiting]) pace[waiting].solo += Math.max(0, stop-f.time);
            if (i+1 != prepHistory.size() || alive < 2) continue;
            validRounds++;
            for (int s = 1; s <= 4; s++) if (f.alive[s]) {
                pace[s].rounds++;
                if (f.states[s] != 3) { pace[s].timeout++; pace[s].last++; pace[s].elapsed += duration; }
                else pace[s].elapsed += ready[s];
            }
            if (unready == 0 && last > 0) pace[last].last++;
        }
    }

    private static double tenth(double v) {
        return new java.math.BigDecimal(v).setScale(1, java.math.RoundingMode.HALF_EVEN).doubleValue();
    }

    private static Object paceJson() throws org.json.JSONException {
        if (validRounds == 0) return JSONObject.NULL;
        JSONObject seats = new JSONObject();
        long total = 0;
        for (int s = 1; s <= 4; s++) {
            Pace p = pace[s];
            total += p.solo;
            seats.put(String.valueOf(s), new JSONObject().put("solo_wait_sec", tenth(p.solo / 1000.0))
                .put("last_ready_count", p.last).put("timeout_count", p.timeout).put("cancel_count", p.cancel)
                .put("avg_ready_sec", tenth(p.elapsed / (1000.0 * Math.max(1, p.rounds)))).put("valid_rounds", p.rounds));
        }
        return new JSONObject().put("total_solo_wait_sec", tenth(total / 1000.0)).put("valid_rounds", validRounds).put("seats", seats);
    }

    private static Object reminderJson() throws org.json.JSONException {
        int[] r = reminders.get(selfSeat);
        if (r == null) return JSONObject.NULL;
        return new JSONObject().put("seat", selfSeat).put("round", r[0]).put("coin", r[1]).put("free_refresh_cnt", r[2])
            .put("skill_id", reminderSkills.get(selfSeat)).put("skill_status", new JSONObject()
                .put("is_active", r[3] != 0).put("cost", r[4]).put("used_count", r[5]).put("limited_count", r[6])
                .put("available_round", r[7]).put("unlock_cur", r[8]).put("unlock_tar", r[9]));
    }

    private static class Generator {
        String id, name;
        boolean equip;
        long base, temp;
        long total() { return base + temp; }
    }

    private static class StackCurve {
        final int[][] peaks = new int[16][2];
        final Map<String, Generator> generators = new LinkedHashMap<>();
    }

    private static final Map<Integer, int[]> owners = new HashMap<>();
    private static final Map<Integer, Map<String, StackCurve>> stacks = new HashMap<>();
    private static int maxStackRound;
    private static final int[] bondRoundBySeat = new int[5];
    private static final Set<String> stackEvents = new HashSet<>();
    private static int stackEventRound;
    private static final Comparator<BondStatus> BOND_ORDER = (a, b) -> {
        if (a.active != b.active) return a.active ? -1 : 1;
        int cmp = Integer.compare(b.count, a.count);
        return cmp != 0 ? cmp : a.name.compareTo(b.name);
    };

    private static StackCurve stackPeak(int seat, int round, String bond, int temp, int total) {
        if (seat < 1 || seat > 4 || round < 1 || round > 15 || bond == null) return null;
        maxStackRound = Math.max(maxStackRound, round);
        StackCurve c = stacks.computeIfAbsent(seat, k -> new java.util.TreeMap<>()).computeIfAbsent(bond, k -> new StackCurve());
        int i = temp == 0 ? 0 : 1;
        c.peaks[round][i] = Math.max(c.peaks[round][i], total);
        return c;
    }

    private static void recordBondPeaks(int seat, int round, List<StrongholdWireDecoder.WireBond> bonds) {
        for (StrongholdWireDecoder.WireBond bond : bonds) {
            if (bond.baseStacks > 0) stackPeak(seat, round, bond.bondId, 0, bond.baseStacks);
            if (bond.tempStacks > 0) stackPeak(seat, round, bond.bondId, 1, bond.tempStacks);
        }
    }

    private static boolean acceptStackTotal(int seat, int id, int temp, int added, int total, String event) {
        if (currentRound < 1 || currentRound > 15 || seat < 1 || seat > 4 || StrongholdWireDecoder.bondId(id) == null
                || (temp != 0 && temp != 1) || added <= 0 || added > total || total > 65535) return false;
        if (stackEventRound != currentRound) {
            stackEvents.clear();
            stackEventRound = currentRound;
        }
        // Repeated step broadcasts must not undo a newer (even lower) board snapshot.
        return stackEvents.add(event + ":" + seat + ":" + id + ":" + temp + ":" + total);
    }

    private static boolean updateLiveBond(int seat, int id, int temp, int total) {
        if (bondRoundBySeat[seat] != currentRound) return false;
        List<BondStatus> bonds = activeBondsBySeat.get(seat);
        if (bonds == null) return false;
        total = Math.min(999, total);
        for (int i = 0; i < bonds.size(); i++) {
            BondStatus b = bonds.get(i);
            if (!b.active || b.bondIdent != id || total <= (temp == 0 ? b.baseStacks : b.tempStacks)) continue;
            // One running component, not a delta or the peak of a past round.
            bonds.set(i, temp == 0 ? b.withStacks(total, b.tempStacks) : b.withStacks(b.baseStacks, total));
            Collections.sort(bonds, BOND_ORDER);
            SeatBoardSnapshot snap = roundLineupSnapshots.getOrDefault(currentRound, Collections.emptyMap()).get(seat);
            if (snap != null) snap.bonds = new ArrayList<>(bonds);
            else captureRoundSeatSnapshot(currentRound, seat);
            return true;
        }
        return false;
    }

    private static boolean recordStacks(StrongholdWireDecoder.Event ev) {
        maxStackRound = Math.max(maxStackRound, currentRound);
        ev.pieceIds.forEach((seat, ids) -> ids.forEach((inst, ident) -> owners.put(inst, new int[] {seat, ident, 0})));
        ev.equipInstToIdentBySeat.forEach((seat, ids) -> ids.forEach((inst, ident) -> owners.put(inst, new int[] {seat, ident, 1})));
        if (ev.bondObservations.isEmpty()) {
            ev.wireBondsBySeat.forEach((seat, bonds) -> recordBondPeaks(seat, ev.round > 0 ? ev.round : currentRound, bonds));
        } else {
            for (StrongholdWireDecoder.BondObservation row : ev.bondObservations)
                recordBondPeaks(row.seat, row.round, row.bonds);
        }
        if (ev.round > 0 && ev.round != currentRound) return false;
        boolean changed = false;
        if ("uplink".equals(ev.kind) || "step".equals(ev.kind)) {
            for (StrongholdWireDecoder.Step step : ev.steps) for (int i = 0; i < step.ops.size(); i++) {
                List<Integer> p = step.params.get(i);
                if (step.ops.get(i) != 12 || p.size() != 5
                        || !acceptStackTotal(p.get(0), p.get(1), p.get(2), p.get(3), p.get(4), "step:" + step.seq)) continue;
                stackPeak(p.get(0), currentRound, StrongholdWireDecoder.bondId(p.get(1)), p.get(2), p.get(4));
                if (ev.stream == ledger.stream) ledger.component(p.get(0), p.get(1), p.get(2), p.get(4));
                changed |= updateLiveBond(p.get(0), p.get(1), p.get(2), p.get(4));
            }
        }
        if (ev.stackUpdates.isEmpty()) return changed;
        int[] owner = owners.get(ev.sourceInstId);
        int seat = owner == null ? selfSeat : owner[0];
        for (int[] u : ev.stackUpdates) {
            if (!acceptStackTotal(seat, u[1], u[0], u[2], u[3], ev.sourceInstId + ":" + ev.reqSeq)) continue;
            StackCurve c = stackPeak(seat, currentRound, StrongholdWireDecoder.bondId(u[1]), u[0], u[3]);
            // The existing historical estimate is not proof of ownership for a live update.
            if (c == null || owner == null) continue;
            if (ev.stream == ledger.stream) ledger.component(seat, u[1], u[0], u[3]);
            changed |= updateLiveBond(seat, u[1], u[0], u[3]);
            boolean equip = owner[2] == 1;
            String id = equip ? StrongholdEnemyCatalog.trapIdForIdent(owner[1]) : StrongholdEnemyCatalog.charIdForIdent(owner[1]);
            if (id.isEmpty()) continue;
            Generator g = c.generators.computeIfAbsent(id, k -> new Generator());
            g.id = id;
            g.name = StrongholdEnemyCatalog.nameForIdent(owner[1]);
            g.equip = equip;
            if (u[0] == 0) g.base += u[2]; else g.temp += u[2];
        }
        return changed;
    }

    private static void writeStacks(JSONObject obj) throws org.json.JSONException {
        JSONObject seats = new JSONObject();
        JSONArray selected = new JSONArray();
        long best = -1;
        for (int s = 1; s <= 4; s++) {
            List<JSONObject> curves = new ArrayList<>();
            long sum = 0;
            for (Map.Entry<String, StackCurve> entry : stacks.getOrDefault(s, Collections.emptyMap()).entrySet()) {
                String bond = entry.getKey();
                StackCurve c = entry.getValue();
                JSONArray series = new JSONArray(), gens = new JSONArray();
                int base = 0, temp = 0, total = 0, peak = 0, peakRound = 1;
                for (int r = 1; r <= maxStackRound; r++) {
                    base = Math.max(base, c.peaks[r][0]);
                    temp = c.peaks[r][1];
                    int delta = base + temp - total;
                    total = base + temp;
                    if (delta > peak) { peak = delta; peakRound = r; }
                    series.put(new JSONObject().put("round", r).put("base", base).put("temp", temp).put("total", total).put("delta", delta));
                }
                if (peak <= 0) continue;
                List<Generator> ranked = new ArrayList<>(c.generators.values());
                ranked.sort((a,b) -> Long.compare(b.total(), a.total()));
                long added = 0;
                for (Generator g : ranked) added += g.total();
                for (Generator g : ranked) gens.put(new JSONObject().put("char_id", g.id).put("name", g.name)
                    .put("is_equip", g.equip).put("perm_added", g.base).put("temp_added", g.temp)
                    .put("total_added", g.total()).put("share_pct", tenth(g.total()*100.0/added)));
                curves.add(new JSONObject().put("seat", s).put("bond_id", bond).put("name", StrongholdEnemyCatalog.covenantName(bond))
                    .put("current_base", base).put("current_temp", temp).put("current_total", total).put("peak_delta", peak)
                    .put("peak_delta_round", peakRound).put("series", series).put("generators", gens));
                sum += total;
            }
            curves.sort((a,b) -> Integer.compare(b.optInt("current_total"), a.optInt("current_total")));
            JSONArray rows = new JSONArray(curves);
            seats.put(String.valueOf(s), rows);
            if (s == selfSeat || (selfSeat == 0 && sum > best)) { selected = rows; best = sum; }
        }
        obj.put("seat_bond_stacks", seats).put("bond_stack_curves", selected);
    }

    private static final class LedgerBond {
        Integer start, open, peak;
        int base, temp, peakBase, peakTemp;
        boolean active, visible;

        JSONArray json(String id) {
            JSONArray item = new JSONArray().put(id).put(start).put(open);
            if (peak != null) item.put(peak).put(peakBase).put(peakTemp);
            return item;
        }
    }

    private static final class LedgerRound {
        final int number;
        Boolean alive;
        final Integer start;
        Integer receipt, coin, spent, upgrade, refresh;
        String stage;
        boolean fighting, finished;
        final Map<String, LedgerBond> bonds = new HashMap<>();
        final List<String> visible = new ArrayList<>();
        final List<Map<String, Object>> tx = new ArrayList<>();
        final Map<String, Object> econ = new LinkedHashMap<>();
        final List<Map<String, Object>> bounties = new ArrayList<>();
        final Map<String, Map<String, Object>> bountyCandidates = new HashMap<>();
        final Set<Integer> kills = new HashSet<>();

        LedgerRound(int number, String stage, Boolean alive, Integer opening, int normal, int gold) {
            this.number = number;
            this.stage = stage;
            this.alive = alive;
            start = Boolean.TRUE.equals(alive) ? opening : null;
            econ.put("mlynar", JSONObject.NULL);
            econ.put("greed_normal", 0);
            econ.put("greed_gold", 0);
            econ.put("thrifty_normal", normal);
            econ.put("thrifty_gold", gold);
            econ.put("lee_normal", false);
            econ.put("lee_gold", false);
            econ.put("sold_next_1", 0);
            econ.put("sold_next_2", 0);
            econ.put("bounties", bounties);
            econ.put("vision_start", JSONObject.NULL);
            econ.put("vision_open", JSONObject.NULL);
            econ.put("vision_active", false);
            econ.put("vision_auto_stacker", false);
            econ.put("unknown_bonus", start == null);
        }

        boolean preparing() { return "prep".equals(stage) || "special_prep".equals(stage); }

        void increment(String key) { econ.put(key, (int) econ.get(key) + 1); }

        void bond(String id, int base, int temp, boolean active, boolean opening, boolean atStart, boolean patch) {
            LedgerBond item = bonds.computeIfAbsent(id, k -> new LedgerBond());
            if (opening) item.start = base;
            if (preparing() || atStart) {
                item.open = base;
                if ("visiShip".equals(id)) {
                    // 休整中跨档即时到账，仅 PREP_FIN 的新增档位留给下轮。
                    if (preparing()) econ.put("vision_start", base);
                    else if (econ.get("vision_start") == JSONObject.NULL && item.start != null)
                        econ.put("vision_start", item.start);
                    econ.put("vision_open", base);
                    econ.put("vision_active", active || base > 0);
                }
            } else if (fighting && "visiShip".equals(id) && item.open != null && base / 10 > item.open / 10) {
                econ.put("vision_combat_crossed", true);
            }
            item.base = base;
            item.temp = temp;
            item.active = active;
            if (fighting && (item.peak == null || base + temp > item.peak)) {
                item.peak = base + temp;
                item.peakBase = base;
                item.peakTemp = temp;
            }
            if (!item.visible && (base > 0 || temp > 0 || patch)) {
                item.visible = true;
                visible.add(id);
            }
        }

        void observe(List<StrongholdWireDecoder.WireBond> rows, boolean opening, boolean atStart, boolean patch) {
            for (StrongholdWireDecoder.WireBond item : rows)
                bond(item.bondId, item.baseStacks, item.tempStacks, item.active, opening, atStart, patch);
        }

        private static JSONArray packTx(Map<String, Object> t) {
            int code;
            switch ((String) t.get("a")) {
                case "buy_op": code = 1; break;
                case "buy_equip": code = 2; break;
                case "free_pick": code = 3; break;
                case "sell": code = 4; break;
                case "equip": code = 5; break;
                case "refresh": code = 6; break;
                case "free_refresh": code = 7; break;
                case "upgrade": code = 8; break;
                case "free_upgrade": code = 9; break;
                case "lock": return new JSONArray().put(10).put(t.get("locked"));
                case "choice": return new JSONArray().put(11).put(t.get("option"));
                case "prep_delta": code = 12; break;
                default: throw new AssertionError(t.get("a"));
            }
            JSONArray item = new JSONArray().put(code).put(t.get("d")).put(t.get("b"));
            if (code == 8 || code == 9) item.put(t.get("lv"));
            else if (code <= 5) {
                Object grade = t.get("g");
                item.put(t.get("id")).put(t.get("n")).put(grade == JSONObject.NULL ? -1 : (boolean) grade ? 1 : 0);
                if (code == 3) item.put("equip".equals(t.get("k")) ? 1 : 0);
                if (code == 5) {
                    boolean consumed = (boolean) t.get("c");
                    item.put(consumed ? 1 : 0).put(consumed ? "" : t.get("t"));
                }
            }
            return item;
        }

        JSONArray json() {
            JSONArray actions = new JSONArray(), layers = new JSONArray();
            for (Map<String, Object> t : tx) actions.put(packTx(t));
            for (String id : visible) layers.put(bonds.get(id).json(id));
            Map<String, Object> sparse = new LinkedHashMap<>();
            for (Map.Entry<String, Object> entry : econ.entrySet()) {
                String key = entry.getKey();
                Object value = entry.getValue();
                if (value == JSONObject.NULL || Boolean.FALSE.equals(value) || ("bounties".equals(key) && bounties.isEmpty()))
                    continue;
                // 观测到的零值和未采集不能合并。
                if (Integer.valueOf(0).equals(value) && !"mlynar".equals(key)
                        && !"vision_start".equals(key) && !"vision_open".equals(key)) continue;
                sparse.put(key, value);
            }
            return new JSONArray().put(number).put(stage).put(fighting ? 1 : 0)
                .put(alive == null ? JSONObject.NULL : alive ? 1 : 0)
                .put(start).put(coin).put(spent).put(upgrade).put(refresh).put(receipt)
                .put(actions).put(layers).put(new JSONObject(sparse));
        }
    }

    // 只保留当前备战基准。回合切换时固化历史，避免轻帧反复构建已结束的流水。
    private static final class RoundLedger {
        int seat, normal, gold;
        String band = "", skill = "", candidate = "";
        boolean closed, incomplete, midJoin = true;
        Object stream;
        LedgerRound row;
        StrongholdWireDecoder.Event shop, refreshBase;
        int refreshCount;
        final JSONArray history = new JSONArray();
        final List<StrongholdWireDecoder.Event> pending = new ArrayList<>();
        final List<StrongholdWireDecoder.Event> unassigned = new ArrayList<>();
        final Set<Integer> seen = new HashSet<>();
        final Set<Integer> confirmedPurchases = new HashSet<>();
        final Set<Object> retiredStreams = new HashSet<>();

        void disconnect() {
            unassigned.clear();
            pending.clear();
            refreshBase = null;
            shop = null;
            candidate = "";
        }

        void interrupt() {
            disconnect();
            if (row != null && !closed) markIncomplete();
        }

        void markIncomplete() {
            incomplete = true;
            row.econ.put("unknown_bonus", true);
        }

        void clearBonuses() {
            normal = gold = 0;
            seen.clear();
            if (row != null) {
                row.kills.clear();
                row.bountyCandidates.clear();
                row.finished = false;
            }
        }

        void close() {
            disconnect();
            closed = true;
            clearBonuses();
        }

        String strategist() {
            if (!band.isEmpty()) return band;
            // 与 STRATEGY_EFFECT_TO_BAND 同源，分支技能未必包含策略家显示名。
            switch (skill) {
                case "aceffect_band_7": return "band_sarkazb";
                case "aceffect_band_8": return "band_lmlee";
                case "aceffect_band_9": return "band_clementia";
                case "aceffect_band_10": return "band_emperor";
                case "aceffect_band_11": return "band_qalaisa";
                case "aceffect_band_12": return "band_weakness";
                case "aceffect_band_13": return "band_damaztic";
                case "aceffect_band_14": return "band_pith";
                case "aceffect_band_15": return "band_cannot";
                case "aceffect_band_16": return "band_ducklord";
                case "aceffect_band_17": return "band_ioleta";
                case "aceffect_band_18": return "band_jesica";
                case "aceffect_band_19": return "band_fang";
                case "aceffect_band_20": return "band_mlynar";
                case "aceffect_band_22": return "band_amiya";
                case "aceffect_band_29": return "band_pepe";
                case "aceffect_band_30": return "band_harold";
                case "aceffect_band_31": case "aceffect_band_32": case "aceffect_band_33": return "band_takecare";
                case "aceffect_band_37": case "aceffect_band_38": return "band_shield";
                case "aceffect_band_53": case "aceffect_band_54": case "aceffect_band_55": return "band_rich";
                case "aceffect_band_61": return "band_amedic";
                case "aceffect_band_62": return "band_kazimier";
                case "aceffect_band_65": return "band_siracusa";
                case "aceffect_band_66": return "band_victoria";
                case "aceffect_band_67": case "aceffect_band_68": return "band_egir";
                case "aceffect_band_69": return "band_sargon";
                case "aceffect_band_70": return "band_lethania";
                case "aceffect_band_71": return "band_ursus";
                case "aceffect_band_72": return "band_random";
                case "aceffect_band_73": return "band_price";
                case "aceffect_band_74": return "band_support";
                case "aceffect_band_75": return "band_closeout";
                case "aceffect_band_76": return "band_bonus";
                case "aceffect_band_77": return "band_smith";
                case "aceffect_band_78": return "band_equipment";
                case "aceffect_band_79": return "band_yan";
                case "aceffect_band_80": return "band_fund";
                case "aceffect_band_81": return "band_kjerag";
                case "aceffect_band_82": return "band_bond";
                case "aceffect_band_83": return "band_yan2";
                case "aceffect_band_84": case "aceffect_band_85": return "band_iberia";
                case "aceffect_band_86": return "band_pudd";
                case "aceffect_band_87": return "band_limit";
                case "aceffect_band_88": case "aceffect_band_89": return "band_jenga";
                case "aceffect_band_90": return "band_prepfin";
                case "aceffect_band_91": return "band_breakaway";
                case "aceffect_band_92": return "band_transfer";
                case "aceffect_band_93": case "aceffect_band_94": return "band_protect";
                case "aceffect_band_96": return "band_copy";
                case "aceffect_band_97": return "band_gain";
                case "aceffect_band_98": return "band_substitute";
                case "aceffect_band_99": return "band_upgrade";
                case "aceffect_band_100": return "band_treasure";
                case "aceffect_band_101": return "band_survive";
                case "aceffect_band_102": return "band_evolve";
                case "aceffect_band_103": return "band_mech";
                case "aceffect_band_104": return "band_kjerag2";
                case "aceffect_band_105": return "band_sell";
                case "aceffect_band_106": return "band_high";
                case "aceffect_band_107": case "aceffect_band_108":
                case "aceffect_band_109": case "aceffect_band_110": return "band_dance";
                case "aceffect_band_111": case "aceffect_band_112": return "band_mess";
                default: return candidate;
            }
        }

        JSONObject json() throws org.json.JSONException {
            JSONArray rounds = new JSONArray();
            for (int i = 0; i < history.length(); i++) rounds.put(history.get(i));
            if (row != null) rounds.put(row.json());
            boolean archived = closed && row != null;
            JSONObject dolls = new JSONObject()
                .put("normal", archived ? row.econ.get("thrifty_normal") : normal)
                .put("gold", archived ? row.econ.get("thrifty_gold") : gold);
            return new JSONObject().put("v", 2).put("seat", seat == 0 ? JSONObject.NULL : seat)
                .put("mode_id", modeId).put("strategist_band_id", strategist()).put("strategist_skill_id", skill)
                .put("mid_join", midJoin).put("thrifty_dolls", dolls)
                .put("rounds", rounds);
        }

        void component(int owner, int ident, int temp, int total) {
            if (closed || owner != seat || row == null || row.number != currentRound || !row.fighting) return;
            String id = StrongholdWireDecoder.bondId(ident);
            LedgerBond b = row.bonds.get(id);
            if (b == null || !b.active || total <= (temp == 1 ? b.temp : b.base)) return;
            row.bond(id, temp == 0 ? total : b.base, temp == 1 ? total : b.temp, true, false, false, false);
        }

        boolean piece(Map<String, Object> tx, int id, boolean equip) {
            String[] meta = resolvePieceMeta(seat, id, true);
            boolean elite = "1".equals(meta[4]);
            tx.put("k", equip ? "equip" : "op");
            tx.put("id", id);
            tx.put("n", meta[2]);
            tx.put("g", meta[0].isEmpty() ? JSONObject.NULL : elite);
            return elite;
        }

        Integer added(Map<Integer, Integer> before, Map<Integer, Integer> after) {
            Integer result = null;
            for (Map.Entry<Integer, Integer> entry : after.entrySet()) {
                if (before.containsKey(entry.getKey())) continue;
                if (result != null) return -1;
                result = entry.getValue();
            }
            return result;
        }

        Map<Integer, Integer> shelf(StrongholdWireDecoder.Event ev) {
            Map<Integer, Integer> slots = new HashMap<>();
            for (int[] item : ev.shopGoodsBySeat.get(seat)) slots.put(item[0], item[2]);
            return slots;
        }

        void refresh(StrongholdWireDecoder.Event ev) {
            // 重播帧不消耗请求；连点时每个已确认回包只推进一次基线。
            StrongholdWireDecoder.Event base = refreshBase;
            StrongholdWireDecoder.Economy before = base.economy.get(seat), after = ev.economy.get(seat);
            int delta = after.coin - before.coin, spent = after.spentTotal - before.spentTotal;
            int free = after.freeRefresh - before.freeRefresh;
            boolean rolled = !ev.refreshSeqBySeat.get(seat).equals(base.refreshSeqBySeat.get(seat))
                || !shelf(ev).equals(shelf(base));
            boolean conflict = after.level != before.level || !ev.pieceIds.get(seat).equals(base.pieceIds.get(seat))
                || !ev.equipInstToIdentBySeat.get(seat).equals(base.equipInstToIdentBySeat.get(seat))
                || !ev.pieceEquipsBySeat.get(seat).equals(base.pieceEquipsBySeat.get(seat));
            if (delta == 0 && spent == 0 && free == 0 && !rolled && !conflict) return;
            refreshBase = null;
            if (conflict || (spent != 0 && spent != -delta)) return;
            boolean paid = delta < 0 && -delta == before.refreshCost && (rolled || free != 0 || spent > 0);
            if (paid || (delta == 0 && (rolled || free < 0))) {
                Map<String, Object> tx = new LinkedHashMap<>();
                tx.put("a", paid ? "refresh" : "free_refresh");
                tx.put("d", delta);
                tx.put("b", after.coin);
                row.tx.add(tx);
                if (--refreshCount > 0) refreshBase = ev;
            }
        }

        boolean change(StrongholdWireDecoder.Event req, StrongholdWireDecoder.Event ev, Map<String, Object> tx) {
            StrongholdWireDecoder.Economy before = shop.economy.get(seat), after = ev.economy.get(seat);
            int delta = after.coin - before.coin;
            tx.put("d", delta);
            tx.put("b", after.coin);
            Map<Integer, Integer> pieces = shop.pieceIds.get(seat), next = ev.pieceIds.get(seat);
            Map<Integer, Integer> equips = shop.equipInstToIdentBySeat.get(seat), inventory = ev.equipInstToIdentBySeat.get(seat);
            switch (req.messageId) {
                case 321:
                    if (delta > 0 || after.level != before.level + 1) return false;
                    tx.put("a", delta == 0 ? "free_upgrade" : "upgrade");
                    tx.put("lv", after.level);
                    break;
                case 317: {
                    Integer id = null;
                    for (int[] g : shop.shopGoodsBySeat.get(seat)) if (g[0] == req.slot) { id = g[2]; break; }
                    if (id == null) id = added(pieces, next);
                    if (id == null) id = added(equips, inventory);
                    if (id == null || id < 0) return false;
                    boolean equip = !StrongholdEnemyCatalog.trapIdForIdent(id).isEmpty() || inventory.containsValue(id);
                    piece(tx, id, equip);
                    boolean free = req.free == 1 || (delta == 0 && after.spentTotal == before.spentTotal);
                    tx.put("a", free ? "free_pick" : equip ? "buy_equip" : "buy_op");
                    break;
                }
                case 325: {
                    Integer id = pieces.get(req.sellInst);
                    if (id == null || next.containsKey(req.sellInst)) return false;
                    boolean gold = piece(tx, id, false);
                    tx.put("a", "sell");
                    String charId = StrongholdEnemyCatalog.charIdForIdent(id);
                    if ("char_4041_chnut".equals(charId) || "char_258_podego".equals(charId))
                        row.increment(gold ? "sold_next_2" : "sold_next_1");
                    break;
                }
                case 323: {
                    Integer id = equips.get(req.equipInst);
                    if (id == null || !pieces.containsKey(req.targetInst)
                            || shop.pieceEquipsBySeat.get(seat).getOrDefault(req.targetInst, Collections.emptyList())
                            .contains(req.equipInst)) return false;
                    boolean attached = ev.pieceEquipsBySeat.get(seat).getOrDefault(req.targetInst, Collections.emptyList())
                        .contains(req.equipInst);
                    if (!attached && inventory.containsKey(req.equipInst)) return false;
                    boolean elite = piece(tx, id, true);
                    tx.put("a", "equip");
                    tx.put("c", !attached);
                    if (attached) tx.put("t", resolvePieceMeta(seat, next.get(req.targetInst), true)[2]);
                    else {
                        String trap = StrongholdEnemyCatalog.trapIdForIdent(id);
                        if ("trap_1116_acarm116".equals(trap)) row.increment(elite ? "greed_gold" : "greed_normal");
                        if ("trap_1113_acarm113".equals(trap)) {
                            if (elite) row.econ.put("thrifty_gold", ++gold);
                            else row.econ.put("thrifty_normal", ++normal);
                        }
                    }
                    break;
                }
                default: return false;
            }
            return true;
        }

        StrongholdWireDecoder.Event ack(StrongholdWireDecoder.Event ev) {
            for (int i = 0; i < pending.size(); i++) {
                StrongholdWireDecoder.Event req = pending.get(i);
                Map<String, Object> tx = new LinkedHashMap<>();
                int mid = req.messageId;
                if (ev.messageId == 320 && mid == 319 && ev.locked == req.locked) {
                    tx.put("a", "lock");
                    tx.put("locked", req.locked);
                } else if (ev.messageId == 332 && mid == 331 && ev.option == req.option) {
                    tx.put("a", "choice");
                    tx.put("option", req.option);
                } else if ((ev.messageId == 354 && mid == 317 && ev.reqSeq == req.reqSeq)
                        || (ev.messageId == 306 && (mid == 321 || mid == 323 || mid == 325))) {
                    if (!change(req, ev, tx)) continue;
                } else continue;
                pending.remove(i);
                row.tx.add(tx);
                return req;
            }
            return null;
        }

        void checkDolls(StrongholdWireDecoder.Event ev, StrongholdWireDecoder.Event matched) {
            Map<Integer, Integer> inventory = ev.equipInstToIdentBySeat.get(seat);
            for (Map.Entry<Integer, Integer> item : shop.equipInstToIdentBySeat.get(seat).entrySet()) {
                int inst = item.getKey();
                if (inventory.containsKey(inst) || (matched != null && matched.messageId == 323 && matched.equipInst == inst))
                    continue;
                String trap = StrongholdEnemyCatalog.trapIdForIdent(item.getValue());
                if (!"trap_1113_acarm113".equals(trap) && !"trap_1116_acarm116".equals(trap)) continue;
                if (shop.pieceEquipsBySeat.get(seat).values().stream().anyMatch(items -> items.contains(inst))
                        || ev.pieceEquipsBySeat.get(seat).values().stream().anyMatch(items -> items.contains(inst))) continue;
                markIncomplete();
                return;
            }
        }

        Boolean alive(StrongholdWireDecoder.Event ev) {
            if (Boolean.TRUE.equals(ev.finishedBySeat.get(seat))) return false;
            Integer hp = ev.hpBySeat.get(seat);
            return hp == null || hp < 0 ? null : hp > 0;
        }

        void bounty(StrongholdWireDecoder.PrepEnemy enemy, int instance) {
            String key = enemy.effectId + ":" + enemy.enemyId;
            if (instance > 0) {
                if (!seen.add(instance)) return;
                Map<String, Object> pending = row.bountyCandidates.remove(key);
                if (pending != null) {
                    pending.put("inst", instance);
                    return;
                }
            } else if (!row.preparing() || row.bountyCandidates.containsKey(key)) return;
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("inst", instance > 0 ? instance : JSONObject.NULL);
            entry.put("enemy_id", enemy.enemyId);
            entry.put("coin", enemy.bounty);
            entry.put("status", "pending");
            row.bounties.add(entry);
            if (instance <= 0) row.bountyCandidates.put(key, entry);
        }

        void settle(StrongholdWireDecoder.Event ev) {
            if (row.bounties.isEmpty() || (ev.round > 0 && ev.round != row.number)) return;
            Set<Integer> escaped = new HashSet<>();
            if (ev.messageId == 311 && !ev.fromRejoin) {
                row.finished = true;
                escaped.addAll(ev.selfEscapedIds);
                row.kills.addAll(ev.selfKillAttackers.keySet());
            } else if (ev.messageId == 335 && "self".equals(row.stage) && !row.finished) {
                row.kills.addAll(ev.selfKillAttackers.keySet());
            }
            for (StrongholdWireDecoder.EscapedEnemy e : ev.escapedEnemies)
                if (!e.isToken && (e.owner == seat || ev.messageId == 337 || ev.messageId == 369)) escaped.add(e.instanceId);
            for (Map<String, Object> entry : row.bounties) {
                if (entry.get("inst") == JSONObject.NULL) continue;
                int inst = (int) entry.get("inst");
                if (escaped.contains(inst)) entry.put("status", "escaped");
                else if (row.finished && row.kills.contains(inst) && "pending".equals(entry.get("status")))
                    entry.put("status", "confirmed");
            }
        }

        void balance(StrongholdWireDecoder.Event ev, StrongholdWireDecoder.Economy economy) {
            shop = ev;
            row.coin = economy.coin;
            row.spent = economy.spentTotal;
            row.upgrade = economy.upgradeCost;
            row.refresh = economy.refreshCost;
            boolean lee = false, elite = false, automatic = false;
            for (int ident : ev.pieceIds.get(seat).values()) {
                String id = StrongholdEnemyCatalog.charIdForIdent(ident);
                if ("char_322_lmlee".equals(id)) {
                    if (StrongholdEnemyCatalog.chessIdForIdent(ident).endsWith("_b")) elite = true;
                    else lee = true;
                }
                if ("char_332_archet".equals(id) || "char_341_sntlla".equals(id) || "char_488_buildr".equals(id))
                    automatic = true;
            }
            row.econ.put("lee_normal", lee);
            row.econ.put("lee_gold", elite);
            row.econ.put("vision_auto_stacker", automatic);
        }

        void snapshot(StrongholdWireDecoder.Event ev, StrongholdWireDecoder.Economy economy, boolean scene) {
            int number = ev.round;
            String stage = scene ? ev.phase : "prep";
            if (number < 1 || number > 15 || (row != null && number < row.number)) return;
            if (economy != null && economy.round != number) economy = null;
            if (ev.messageId != 306) refreshBase = null;
            boolean fresh = row == null || row.number != number;
            if (ev.messageId == 354) {
                if (confirmedPurchases.contains(ev.reqSeq)) return;
                if (shop != null && (fresh || !row.preparing() || ack(ev) == null)) return;
                confirmedPurchases.add(ev.reqSeq);
            }
            String currentSkill = ev.skillIdBySeat.getOrDefault(seat, "");
            if (economy != null && !currentSkill.isEmpty()) skill = currentSkill;
            if ("loading".equals(stage)) return;
            Boolean observed = alive(ev);
            if (fresh) {
                if (shop != null && economy != null) checkDolls(ev, null);
                pending.clear();
                refreshBase = null;
                shop = null;
                boolean opening = scene && ("prep".equals(stage) || "special_prep".equals(stage));
                LedgerRound next = new LedgerRound(number, stage, observed,
                    opening && economy != null && economy.spentTotal == 0 ? economy.coin : null, normal, gold);
                if (row != null) {
                    if (number == row.number + 1) row.receipt = next.start;
                    history.put(row.json());
                }
                if (number == 1 && next.start != null) midJoin = false;
                incomplete |= next.start == null || number != history.length() + 1;
                next.econ.put("unknown_bonus", incomplete);
                row = next;
            } else if (observed != null) row.alive = observed;
            if (!scene && !row.preparing()) return;
            boolean combat = "self".equals(stage) || "assist".equals(stage) || "boss".equals(stage);
            boolean atStart = scene && ("self".equals(stage) || "boss".equals(stage)) && !row.fighting;
            String prevStage = row.stage;
            if (scene) {
                if (!stage.equals(prevStage)) pending.clear();
                row.stage = stage;
                row.fighting = combat;
            }
            if (!Boolean.TRUE.equals(row.alive)) return;
            if (economy != null && (row.preparing() || row.fighting)) {
                if (row.preparing() || atStart) {
                    if (scene && "special_prep".equals(prevStage) && "prep".equals(stage) && shop != null) {
                        StrongholdWireDecoder.Economy before = shop.economy.get(seat);
                        if (economy.spentTotal == before.spentTotal && economy.coin != before.coin) {
                            Map<String, Object> tx = new LinkedHashMap<>();
                            tx.put("a", "prep_delta");
                            tx.put("d", economy.coin - before.coin);
                            tx.put("b", economy.coin);
                            row.tx.add(tx);
                        }
                    }
                    if (refreshBase != null) refresh(ev);
                    if (shop != null) checkDolls(ev, ev.messageId == 306 ? ack(ev) : null);
                    balance(ev, economy);
                }
                row.observe(economy.bonds, fresh && row.start != null, atStart, false);
                if (!"special_prep".equals(row.stage) && economy.valueTarget != null && economy.valueTarget[0] >= 0)
                    row.econ.put("mlynar", Math.min(3, economy.valueTarget[0]));
                for (StrongholdWireDecoder.PrepEnemy enemy : economy.enemies) {
                    if (enemy.bounty == 0) continue;
                    boolean found = false;
                    for (StrongholdWireDecoder.PrepEnemy spawn : ev.bountySpawns.getOrDefault(seat, Collections.emptyList())) {
                        if (spawn.effectId == enemy.effectId && spawn.enemyId.equals(enemy.enemyId)) {
                            bounty(enemy, spawn.instId);
                            found = true;
                        }
                    }
                    if (!found) bounty(enemy, enemy.instId);
                }
                if (row.fighting && !row.bountyCandidates.isEmpty()) {
                    row.bounties.removeIf(entry -> entry.get("inst") == JSONObject.NULL);
                    row.bountyCandidates.clear();
                }
            }
            if (row.fighting) for (StrongholdWireDecoder.BondObservation obs : ev.bondObservations)
                if (obs.seat == seat && obs.round == number && (economy == null || obs.bonds != economy.bonds))
                    row.observe(obs.bonds, false, false, false);
        }

        static boolean request(int mid) {
            return mid == 315 || mid == 317 || mid == 319 || mid == 321 || mid == 323 || mid == 325 || mid == 331;
        }

        void accept(StrongholdWireDecoder.Event ev) {
            int mid = ev.messageId;
            if (closed) return;
            if (mid == 809 && row == null) candidate = ev.bandId;
            if (mid == 802 && row == null && candidate.isEmpty() && ev.teamBands.size() == 1) {
                Set<String> choices = new HashSet<>(ev.teamBands);
                choices.addAll(ev.tailBands);
                choices.remove("");
                if (choices.size() == 1) candidate = choices.iterator().next();
            }
            if (selfSeat < 1 || selfSeat > 4) {
                if (request(mid) || mid == 306 || mid == 320 || mid == 332 || mid == 376) {
                    if (unassigned.size() == 64) unassigned.remove(0);
                    unassigned.add(ev);
                } else if (mid == 300 || mid == 302) unassigned.clear();
                return;
            }
            if (seat != 0 && seat != selfSeat) return;
            if (stream != null && ev.stream != stream && (mid != 300 || retiredStreams.contains(ev.stream))) return;
            if (!unassigned.isEmpty()) {
                List<StrongholdWireDecoder.Event> waiting = new ArrayList<>(unassigned);
                unassigned.clear();
                for (StrongholdWireDecoder.Event observed : waiting)
                    if (observed.stream == ev.stream) accept(observed);
            }
            seat = selfSeat;
            if (mid == 300) {
                if (stream != null && stream != ev.stream) {
                    // 仅本局作废旧连接标记；另一局的 300 已由 clearMatch 创建新账本。
                    retiredStreams.add(stream);
                    confirmedPurchases.clear();
                    clearBonuses();
                    incomplete = true;
                    if (row != null && row.number == ev.round) {
                        row.econ.put("unknown_bonus", true);
                        row.econ.put("thrifty_normal", 0);
                        row.econ.put("thrifty_gold", 0);
                        row.bounties.clear();
                    }
                }
                disconnect();
                band = ev.bandIds.getOrDefault(seat, "");
            }
            stream = ev.stream;
            boolean scene = mid == 300 || mid == 302;
            StrongholdWireDecoder.Economy economy = ev.economy.get(seat);
            if (scene || economy != null) snapshot(ev, economy, scene);
            if (mid == 310 && row != null) {
                Boolean observed = alive(ev);
                if (observed != null && !observed.equals(row.alive)) {
                    row.alive = observed;
                    stateVersion++;
                }
            }
            if (row == null || !Boolean.TRUE.equals(row.alive)) {
                refreshBase = null;
                return;
            }
            if (mid == 376 || ((mid == 320 || mid == 332) && ev.seat == seat)) refreshBase = null;
            if (row.preparing()) {
                if (shop != null && request(mid)) {
                    if (mid == 315) {
                        if (pending.isEmpty()) {
                            refreshCount = refreshBase == null ? 1 : refreshCount + 1;
                            refreshBase = shop;
                        }
                        return;
                    }
                    refreshBase = null;
                    if (mid == 317 && (confirmedPurchases.contains(ev.reqSeq)
                            || pending.stream().anyMatch(req -> req.messageId == 317 && req.reqSeq == ev.reqSeq))) return;
                    if (mid == 331) for (StrongholdWireDecoder.Event req : pending)
                        if (req.messageId == 331 && req.option == ev.option) return;
                    pending.add(ev);
                } else if ((mid == 320 || mid == 332) && ev.seat == seat) ack(ev);
            }
            if (mid == 328 && ev.seat == seat && (row.preparing() || row.fighting))
                row.observe(ev.wireBondsBySeat.getOrDefault(seat, Collections.emptyList()), false, false, true);
            if (scene || mid == 311 || mid == 313 || mid == 335 || mid == 337 || mid == 369) settle(ev);
        }
    }

    private static void clearProtocolState() {
        ledger = new RoundLedger();
        stacks.clear();
        stackEvents.clear();
        stackEventRound = 0;
        java.util.Arrays.fill(bondRoundBySeat, 0);
        owners.clear();
        maxStackRound = 0;
        playerGameStates.clear();
        playerConnStates.clear();
        finishedBySeat.clear();
        eliminatedAt.clear();
        runtimeHp.clear();
        reminders.clear();
        reminderSkills.clear();
        rawBans.clear();
        bannedIds.clear();
        teamBans.clear();
        teamBanIds.clear();
        pendingTeam = null;
        modeId = "";
        prepForceEndTs = 0;
        prepRound = validRounds = 0;
        prepHistory.clear();
        pace = newPace();
        bossFrames = new BossFrames();
        previousBossReports.clear();
        bossGroups.clear();
        defeatedBossRounds.clear();
        streakBySeat.clear();
        positions.clear();
        posMeta.clear();
        pieceIds.clear();
        pieceEquipsBySeat.clear();
        equipInstToIdentBySeat.clear();
        skillIdBySeat.clear();
        pieceHistoryBySeat.clear();
        selfBattlePeaksByRound.clear();
        roundLineupSnapshots.clear();
        squadSlotsBySeat.clear();
    }

    static synchronized void resetMatch() {
        stateVersion++;
        clearMatch();
        lastUpdateAt = System.currentTimeMillis();
        pushToOverlay();
    }

    private static void recordBroadcastMilestone(StrongholdWireDecoder.Event ev) {
        if (broadcastMilestones.size() >= 24) return;
        for (JSONObject row : broadcastMilestones) {
            if (row.optInt("code") == ev.milestoneCode && row.optInt("seat") == ev.seat
                    && row.optInt("round") == currentRound) return;
        }
        try {
            broadcastMilestones.add(new JSONObject().put("code", ev.milestoneCode).put("seat", ev.seat)
                .put("round", currentRound).put("args", new JSONArray(ev.milestoneArgs)));
        } catch (org.json.JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private static void clearMatch() {
        livePoll = null;
        sessionFresh = false;
        overlayPresence = OverlayPresence.NORMAL;
        selfBoardVersion = 0;
        selfShopGoods = Collections.emptyList();
        if (matchSerial > 0) {
            prevTraceMatchSerial = matchSerial;
            prevPrepTraceJson = currentTraceJson();
        }
        prepTrace = new JSONArray();
        prepTraceTruncated = false;
        lastTraceSignature = null;
        traceLastMs = 0;
        confirmedPhaseRound = 0;
        traceGoods = Collections.emptyList();
        traceTraps = Collections.emptyMap();
        traceRawBonds = Collections.emptyList();
        traceRefreshSeq = traceGoodsType = traceSpecialRefresh = 0;
        broadcastMilestones.clear();
        clearProtocolState();
        matchSerial = 0;
        careerMatchKey = "";
        currentRound = 0;
        phase = "idle";
        selfSeat = 0;
        stageSeed = 0;
        stageId = "";
        bossIdRaw = "";
        hiddenBossIdRaw = "";
        bossPlanIdByHidden.clear();
        bossHp = -1;
        bossMaxHp = 0;
        bossStartMs = 0;
        bossLastMs = 0;
        bossCombatStartMs = 0;
        bossCombatEndMs = 0;
        playerNames.clear();
        hpBySeat.clear();
        shopLevelBySeat.clear();
        bossDamageBySeat.clear();
        bossDefeated = false;
        bossRoundNumber = 0;
        bossMilestonePctBySeat.clear();
        squadBondsBySeat.clear();
        activeBondsBySeat.clear();
        bannedCovenants.clear();
        bansConfirmed = false;
        spawnPlanByRound.clear();
        ambiguousSpawnPreviews = null;
        leaksByRound.clear();
        eventLogs.clear();
        seenEventLogKeys.clear();
    }

    static synchronized void notePacket() { packetCount++; LanHostServer.onCaptureUpdated(); }

    private static RoundLeakRecord leakRecord(int round) {
        int r = Math.max(1, Math.min(15, round));
        RoundLeakRecord rec = leaksByRound.get(r);
        if (rec == null) {
            rec = new RoundLeakRecord();
            leaksByRound.put(r, rec);
        }
        return rec;
    }

    static synchronized void accept(StrongholdWireDecoder.Event ev) {
        accept(ev, true);
    }

    static synchronized void accept(StrongholdWireDecoder.Event ev, boolean liveStream) {
        accept(ev, System.currentTimeMillis(), System.nanoTime() / 1_000_000L, liveStream);
    }

    static synchronized void accept(StrongholdWireDecoder.Event ev, long now) {
        accept(ev, now, now, true);
    }

    private static void replaceCovenantBans(List<String> ids, boolean confirmed) {
        bannedIds.clear();
        bannedIds.addAll(ids);
        bannedCovenants.clear();
        for (String id : ids) {
            String name = StrongholdEnemyCatalog.covenantName(id);
            if (name != null && !bannedCovenants.contains(name)) bannedCovenants.add(name);
        }
        bansConfirmed = confirmed;
    }

    private static boolean acceptsTeamMode(String teamMode, String mode) {
        return !"mode_solo_stage".equals(mode) && !mode.startsWith("mode_training_") && !mode.startsWith("mode_single_")
            && (mode.isEmpty() || teamMode.isEmpty() || teamMode.equals(mode));
    }

    private static void assignSelfSeat(int seat) {
        if (seat < 1 || seat > 4) return;
        if (selfSeat == seat) return;
        if (selfSeat != 0) {
            rawBans.clear();
            rawBans.putAll(teamBans);
            replaceCovenantBans(teamBanIds, !teamBanIds.isEmpty() || !teamBans.isEmpty());
        }
        selfSeat = seat;
        for (RoundLeakRecord rec : leaksByRound.values()) {
            for (String key : rec.selfEscapes) rec.escapeOwners.putIfAbsent(key, selfSeat);
        }
    }

    private static void tryIdentifySelfSeatFromPendingEscapes() {
        if (selfSeat >= 1 && selfSeat <= 4) return;
        int candidate = 0;
        for (RoundLeakRecord rec : leaksByRound.values()) {
            if (rec.escapeOwners.isEmpty()) continue;
            for (String key : rec.selfLeakKeys) {
                Integer owner = rec.escapeOwners.get(key);
                if (owner != null && owner >= 1 && owner <= 4) {
                    if (candidate == 0) candidate = owner;
                    else if (candidate != owner) return;
                }
            }
        }
        if (candidate >= 1 && candidate <= 4) {
            assignSelfSeat(candidate);
        }
    }

    static synchronized void accept(StrongholdWireDecoder.Event ev, long wallNowMs, long monoNowMs) {
        accept(ev, wallNowMs, monoNowMs, true);
    }

    static synchronized void accept(StrongholdWireDecoder.Event ev, long wallNowMs, long monoNowMs, boolean liveStream) {
        long now = wallNowMs;
        if (ev == null) return;
        if ("phase".equals(ev.kind) && stageSeed != 0 && ev.stageSeed == stageSeed
                && ev.round > 0 && ev.round < currentRound) return; // delayed replay after foreground resume
        messageCount++;
        lastUpdateAt = now;
        int prevRound = currentRound;
        String prevPhase = phase;
        int prevSeat = selfSeat, prevMatch = matchSerial;
        OverlayPresence prevPresence = overlayPresence;
        String prevMode = modeId;
        Map<Integer, Integer> prevPieces = pieceIds.get(selfSeat);
        List<ShopGoodSnapshot> prevShelf = selfShopGoods;
        boolean shouldPushOverlay = true;
        boolean counterOnly = false;

        boolean team = "team_status".equals(ev.kind);
        if (ev.messageId == 809 || (team && ev.bannedBonds.isEmpty() && ev.bannedUnits.isEmpty())) {
            if (liveStream && currentRound == 0) ledger.accept(ev);
            return;
        }
        if (RoundLedger.request(ev.messageId)) {
            if (liveStream) ledger.accept(ev);
            return;
        }
        if (team && (stageSeed != 0 || currentRound > 0)) {
            // 队友离队也会重发禁选；短断、观战和单轮结算都不是本人离局。
            if (!"end".equals(phase) && overlayPresence != OverlayPresence.EXITED
                    && playerConnStates.getOrDefault(selfSeat, 0) != 3) {
                pendingTeam = ev;
                pendingTeamSeed = stageSeed;
                pendingTeamSerial = matchSerial;
                return;
            }
            clearMatch();
        }
        if ("phase".equals(ev.kind) || team) {
            StrongholdWireDecoder.Event teamSource = team ? ev : null;
            boolean newSeed = ev.messageId == 300 && ev.stageSeed != 0 && stageSeed != 0 && ev.stageSeed != stageSeed;
            boolean incompatibleDraft = ev.messageId == 300 && stageSeed == 0 && currentRound > 1
                && (ev.round < currentRound || (ev.selfUid > 0 && selfSeat > 0 && ev.selfUid != selfSeat
                    && !eliminatedAt.containsKey(selfSeat))
                    || (!modeId.isEmpty() && !ev.modeId.isEmpty() && !modeId.equals(ev.modeId)));
            boolean openingReset = ev.round == 1 && (currentRound > 1 || "end".equals(phase))
                && ("prep".equals(ev.phase) || "special_prep".equals(ev.phase));
            if (newSeed || openingReset || incompatibleDraft) {
                if (pendingTeam != null && pendingTeamSeed == stageSeed && pendingTeamSerial == matchSerial
                        && acceptsTeamMode(pendingTeam.modeId, ev.modeId)
                        && ev.bannedBonds.isEmpty() && ev.bannedUnitBonds.isEmpty() && ev.bannedUnits.isEmpty()) {
                    teamSource = pendingTeam;
                }
                List<StrongholdWireDecoder.SpawnPreview> openingPreviews = ambiguousSpawnPreviews;
                clearMatch();
                mergeSpawns(openingPreviews);
                matchSerial = ++lastMatchSerial;
                phase = "loading";
                stageSeed = ev.stageSeed;
                appendLog("match:" + matchSerial, now, 1, "match", 0, 0, "", 0, "新对局开始 · 抓包同步已就绪");
            } else if (ev.stageSeed != 0 && stageSeed == 0) {
                // 退场后的 802 和无模式 R1 都可能先建立草稿，首个正式场景才确定兼容性。
                if ((!teamBans.isEmpty() || !teamBanIds.isEmpty()) && !acceptsTeamMode(modeId, ev.modeId)) {
                    teamBans.clear();
                    teamBanIds.clear();
                    rawBans.clear();
                    replaceCovenantBans(teamBanIds, false);
                }
                stageSeed = ev.stageSeed;
                if (matchSerial == 0) matchSerial = ++lastMatchSerial;
                appendLog("match:" + matchSerial, now, Math.max(1, ev.round), "match", 0, 0, "", 0, "对局已连接 · 实时抓包同步中");
            }

            if (teamSource != null) {
                if (!teamSource.modeId.isEmpty()) modeId = teamSource.modeId;
                teamBans.clear();
                teamBans.putAll(teamSource.bannedUnits);
                teamBanIds.clear();
                teamBanIds.addAll(teamSource.bannedBonds);
            }
            if (!ev.modeId.isEmpty()) modeId = ev.modeId;
            if ("phase".equals(ev.kind)) {
                prepForceEndTs = ev.forceEndTs;
                int next = "prep".equals(ev.phase) ? ev.round : 0;
                if (next != prepRound) {
                    if (prepRound != 0) closePrep(now);
                    prepHistory.clear();
                    prepRound = next;
                }
            }
            if (ev.selfUid >= 1 && ev.selfUid <= 4 && !eliminatedAt.containsKey(selfSeat)) assignSelfSeat(ev.selfUid);
            if (ev.stageId != null && !ev.stageId.isEmpty()) stageId = ev.stageId;
            if (ev.bossId != null && !ev.bossId.isEmpty()) bossIdRaw = ev.bossId;
            if (ev.hiddenBossId != null && !ev.hiddenBossId.isEmpty()) hiddenBossIdRaw = ev.hiddenBossId;
            if (!ev.bossPlanIds.isEmpty()) bossPlanIdByHidden.putAll(ev.bossPlanIds);
            for (Map.Entry<Integer, String> p : ev.players.entrySet()) {
                if (p.getKey() >= 1 && p.getKey() <= 4 && p.getValue() != null && !p.getValue().trim().isEmpty()) {
                    playerNames.put(p.getKey(), p.getValue().trim());
                }
            }
            for (Map.Entry<Integer, Map<String, List<String>>> sb : ev.squadBondsBySeat.entrySet()) {
                if (sb.getKey() >= 1 && sb.getKey() <= 4 && sb.getValue() != null) {
                    if (sb.getValue().isEmpty()) squadBondsBySeat.remove(sb.getKey());
                    else squadBondsBySeat.put(sb.getKey(), sb.getValue());
                }
            }
            for (Map.Entry<Integer, List<StrongholdWireDecoder.SquadSlot>> ss : ev.squadSlotsBySeat.entrySet()) {
                if (ss.getKey() >= 1 && ss.getKey() <= 4 && ss.getValue() != null) {
                    if (ss.getValue().isEmpty()) squadSlotsBySeat.remove(ss.getKey());
                    else squadSlotsBySeat.put(ss.getKey(), new ArrayList<>(ss.getValue()));
                }
            }

            if (teamSource != null || ev.ownBansReceived || !ev.bannedUnits.isEmpty()) {
                rawBans.clear();
                rawBans.putAll(ev.bannedUnits.isEmpty() ? teamBans : ev.bannedUnits);
            }
            if (teamSource != null || ev.ownBansReceived || !ev.bannedBonds.isEmpty() || !ev.bannedUnitBonds.isEmpty()) {
                List<String> srcBonds = !ev.bannedBonds.isEmpty() ? ev.bannedBonds
                        : !ev.bannedUnitBonds.isEmpty() ? ev.bannedUnitBonds : teamBanIds;
                replaceCovenantBans(srcBonds, true);
                if (matchSerial == 0) matchSerial = ++lastMatchSerial;
            }

            bossGroups.putAll(ev.bossGroups);
            if (ev.round >= 1 && ev.round <= 15) {
                boolean bossScene = "boss".equals(ev.phase) || (("settle".equals(ev.phase) || "end".equals(ev.phase))
                    && (ev.bossHp > 0 || ev.defeatedBossRounds.contains(ev.round)));
                if (bossScene && ev.round != bossRoundNumber) {
                    if (bossRoundNumber > 0) previousBossReports.put(bossRoundNumber, bossReport());
                    bossFrames = new BossFrames();
                    bossRoundNumber = ev.round;
                    bossDefeated = false;
                    bossMilestonePctBySeat.clear();
                    bossHp = -1;
                    bossStartMs = bossLastMs = 0;
                    bossCombatStartMs = 0;
                    bossCombatEndMs = 0;
                    bossMaxHp = 0;
                    bossDamageBySeat.clear();
                }
                currentRound = ev.round;
            }
            if (!team && ev.phase != null && !ev.phase.isEmpty()) {
                if ("boss".equals(ev.phase) && bossStartMs == 0) {
                    bossStartMs = now;
                    bossLastMs = now;
                    bossCombatStartMs = 0;
                    bossCombatEndMs = 0;
                }
                if (("settle".equals(ev.phase) || "end".equals(ev.phase))
                        && bossCombatStartMs > 0 && bossCombatEndMs == 0
                        && (ev.round == bossRoundNumber || currentRound == bossRoundNumber)) {
                    bossCombatEndMs = now;
                }
                phase = ev.phase;
                confirmedPhaseRound = ev.round > 0 ? ev.round : currentRound;
            }

            updateRuntimeMaps(ev, now);
            mergeSpawns(ev.spawnPreviews);

            if (!ev.lastHpCostBySeat.isEmpty() && ev.round >= 1 && ev.round <= 15) {
                boolean isPrepLike = "prep".equals(ev.phase) || "special_prep".equals(ev.phase);
                int costRound = isPrepLike ? (ev.round - 1) : ev.round;
                boolean fromBoss = "boss".equals(prevPhase) && prevRound == costRound;
                if (costRound >= 1 && costRound <= 15 && !fromBoss && costRound != bossRoundNumber) {
                    RoundLeakRecord costRec = leakRecord(costRound);
                    boolean skippedTransition = "self".equals(prevPhase) && prevRound == costRound
                        && (isPrepLike || "settle".equals(ev.phase));
                    if (skippedTransition && !costRec.hasHelpEvidence()) {
                        costRec.helpSkipped = true;
                    }
                    for (Map.Entry<Integer, Integer> hc : ev.lastHpCostBySeat.entrySet()) {
                        int s = hc.getKey();
                        int cost = hc.getValue();
                        if (s < 1 || s > 4 || cost < 0) continue;
                        if (cost > costRec.hpCostBySeat[s]) costRec.hpCostBySeat[s] = cost;
                        if (costRec.helpSkipped && cost > costRec.skippedHpCostBySeat[s]) {
                            costRec.skippedHpCostBySeat[s] = cost;
                        }
                    }
                }
            }

            if (ev.hasEscapedSection) {
                int r = ev.round > 0 ? ev.round : Math.max(1, currentRound);
                RoundLeakRecord rec = leakRecord(r);
                rec.hasEscapedReported = true;
                // 按席位汇总本回合漏出数
                int[] counts = new int[5];
                for (StrongholdWireDecoder.EscapedEnemy ee : ev.escapedEnemies) {
                    String eKey = ee.instanceId + ":" + ee.isToken;
                    if (ee.owner >= 1 && ee.owner <= 4) {
                        counts[ee.owner]++;
                        rec.escapeOwners.put(eKey, ee.owner);
                    }
                    String eid = resolveEnemyId(ee.enemyId, ee.instanceId, ee.isToken);
                    if (!eid.isEmpty()) {
                        rec.escapeEnemyIds.put(eKey, eid);
                    }
                    if (ee.isSpecial) {
                        rec.escapeSpecial.put(eKey, Boolean.TRUE);
                    }
                    if (ee.owner >= 1 && ee.owner <= 4) {
                        appendLog(
                            "leak:" + r + ":" + ee.instanceId + ":" + ee.isToken,
                            now, r, "leak", ee.owner, 0, eid, 1, "本路漏出"
                        );
                    }
                }
                for (int s = 1; s <= 4; s++) {
                    if (counts[s] > rec.leakedBySeat[s]) rec.leakedBySeat[s] = counts[s];
                }
                tryIdentifySelfSeatFromPendingEscapes();
            }
            if (ev.bossHp >= 0) {
                bossHp = ev.bossHp;
                if (bossHp > bossMaxHp) bossMaxHp = bossHp;
                if ("boss".equals(ev.phase)) bossLastMs = now;
                int br = ev.round > 0 ? ev.round : Math.max(14, currentRound);
                String bEid = EnemyPortraitAtlas.resolveBossEnemyId(resolveActiveBossIdRaw(br >= 15));
                appendLog("boss:" + br, now, br, "boss", 0, 0, bEid, 1, "首领战开始");
            }
            if (ev.anyBossDefeated && ((bossRoundNumber > 0 && (bossRoundNumber < 14
                || ev.defeatedBossRounds.contains(bossRoundNumber))) || ev.defeatedBossRounds.contains(ev.round))) bossDefeated = true;
            if (bossDefeated) {
                bossHp = 0;
                if (bossCombatEndMs == 0) bossCombatEndMs = now;
                if (bossRoundNumber > 0) defeatedBossRounds.add(bossRoundNumber);
            }
        } else if ("step".equals(ev.kind) || "uplink".equals(ev.kind)) {
            boolean uplink = "uplink".equals(ev.kind);
            if (uplink && selfSeat == 0 && ev.seat >= 1 && ev.seat <= 4 && seatHp(ev.seat) != 0) {
                assignSelfSeat(ev.seat);
            }
            boolean combat = currentRound == bossRoundNumber && "boss".equals(phase);
            boolean terminal = currentRound == bossRoundNumber && ("settle".equals(phase) || "end".equals(phase));
            shouldPushOverlay = (combat || (!uplink && terminal)) && applyBossSteps(ev, uplink, now);
            if (shouldPushOverlay) bossLastMs = now;
            // 普通战斗的 341/344/348 仅 op 12 可能改叠层；首领覆盖率仍须逐帧记账。
            counterOnly = !combat && !terminal;
            if (counterOnly) for (StrongholdWireDecoder.Step step : ev.steps) {
                if (step.ops.contains(12)) { counterOnly = false; break; }
            }
        } else if ("board_position".equals(ev.kind)) {
            positions.putAll(ev.positions);
            posMeta.putAll(ev.posMeta);
            updateSeatBonds(ev);
            if (currentRound >= 1 && currentRound <= 15 && ev.seat >= 1 && ev.seat <= 4) {
                captureRoundSeatSnapshot(currentRound, ev.seat);
            }
        } else if ("broadcast_milestone".equals(ev.kind)) {
            recordBroadcastMilestone(ev);
        } else if ("boss_ratio".equals(ev.kind)) {
            for (Map.Entry<Integer, Integer> e : ev.bossMilestonePctBySeat.entrySet()) {
                bossMilestonePctBySeat.merge(e.getKey(), e.getValue(), Math::max);
                if (e.getValue() != null && e.getValue() > 0 && bossCombatStartMs == 0) bossCombatStartMs = now;
            }
        } else if ("preparation".equals(ev.kind)) {
            // 同席已有新棋盘时拒绝旧快照；中途入局仍可用其他席位的首包补齐本数。
            if (ev.round > 0 && ev.round < currentRound) {
                for (int n = ev.round + 1; n <= currentRound; n++) {
                    Map<Integer, SeatBoardSnapshot> newer = roundLineupSnapshots.get(n);
                    if (newer != null && newer.containsKey(ev.seat)) return;
                }
            }
            if (ev.round >= 1 && ev.round <= 15 && ev.round >= currentRound) {
                currentRound = ev.round;
                if (confirmedPhaseRound != ev.round) phase = "prep";
            }
            if (ev.seat >= 1 && ev.seat <= 4) {
                // 306 备战帧会广播给全员（常先发 1P），仅 354 购买响应属于本机席位（与 PC analyzer.py 严格一致）
                if (ev.messageId == 354 && selfSeat == 0 && seatHp(ev.seat) != 0) {
                    assignSelfSeat(ev.seat);
                }
                if (ev.hp >= 0 && (ev.round >= currentRound || !hpBySeat.containsKey(ev.seat))) hpBySeat.put(ev.seat, ev.hp);
            }
            shouldPushOverlay |= updateShopLevels(ev);
        } else if ("runtime".equals(ev.kind)) {
            shouldPushOverlay = updateRuntimeMaps(ev, now);
            counterOnly = ev.messageId == 310 && bossRoundNumber == 0 && bossStartMs == 0;
        } else if ("spawn_plan".equals(ev.kind)) {
            // 上行 303 不带局号，含 R1 的全量预告也可能只是本局迟到包。
            if (currentRound > 1 && !"end".equals(phase) && overlayPresence != OverlayPresence.EXITED
                    && ev.spawnPreviews.stream().anyMatch(sp -> sp.roundNumber == 1 && sp.actionIndex >= 0)) {
                ambiguousSpawnPreviews = Collections.unmodifiableList(new ArrayList<>(ev.spawnPreviews));
            } else {
                mergeSpawns(ev.spawnPreviews);
            }
        } else if (currentRound > 0 && ("self_escape".equals(ev.kind) || "help_escape".equals(ev.kind))) {
            RoundLeakRecord rec = leakRecord(currentRound);
            StrongholdWireDecoder.EscapedEnemy enemy = ev.escapedEnemies.get(0);
            String key = enemy.instanceId + ":" + enemy.isToken;
            if ("self_escape".equals(ev.kind) && "self".equals(phase) && (selfSeat == 0 || seatHp(selfSeat) != 0)
                    && rec.selfLeaksRaw < 0 && rec.selfEscapes.add(key)) {
                if (selfSeat >= 1 && selfSeat <= 4) {
                    rec.escapeOwners.put(key, selfSeat);
                }
            } else if ("help_escape".equals(ev.kind) && "assist".equals(phase) && !rec.helpSettled && rec.helpEscapes.add(key)) {
                Integer owner = rec.escapeOwners.get(key);
                if (owner != null) rec.escapedBySeat[owner]++;
            }
        } else if ("self_kill".equals(ev.kind) && "self".equals(phase) && currentRound > 0 && seatHp(selfSeat) != 0) {
            RoundLeakRecord rec = leakRecord(currentRound);
            if (rec.selfLeaksRaw < 0) recordKillOperators(rec, ev);
        } else if ("self_battle_info".equals(ev.kind) && ev.round >= 1 && ev.round <= 15 && seatHp(selfSeat) != 0) {
            if (ev.round == currentRound) {
                RoundLeakRecord rec = leakRecord(currentRound);
                rec.charInfo.putAll(ev.charInfo);
                rec.charStatus.putAll(ev.charStatus);
            }
            Map<Integer, int[]> roundPeaks = selfBattlePeaksByRound.computeIfAbsent(ev.round, k -> new HashMap<>());
            for (Map.Entry<Integer, int[]> e : ev.charInfo.entrySet()) {
                int[] v = e.getValue();
                if (v == null || v.length < 2 || v[0] <= 0) continue;
                int[] cur = roundPeaks.get(e.getKey());
                if (cur == null || v[0] > cur[0] || (v[0] == cur[0] && v[1] > cur[1])) {
                    roundPeaks.put(e.getKey(), new int[] { v[0], v[1] });
                }
            }
        } else if ("self_finish".equals(ev.kind)) {
            if (ev.round >= 1 && ev.round <= 15 && !ev.fromRejoin) {
                boolean selfEliminated = selfSeat >= 1 && selfSeat <= 4 && seatHp(selfSeat) == 0;
                if (!selfEliminated) {
                    if (ev.round > currentRound) currentRound = ev.round;
                    RoundLeakRecord rec = leakRecord(ev.round);
                    if (ev.selfEscapedCount >= 0) {
                        if (rec.selfLeaksRaw < 0 && ev.round == currentRound) {
                            OverlayService.notifyRoundFinish();
                        }
                        rec.selfLeaksRaw = ev.selfEscapedCount;
                        rec.selfLeakKeys.clear();
                        for (int id : ev.selfEscapedIds) rec.selfLeakKeys.add(id + ":false");
                        for (int id : ev.selfEscapedTokenIds) rec.selfLeakKeys.add(id + ":true");
                        tryIdentifySelfSeatFromPendingEscapes();
                    }
                    recordKillOperators(rec, ev);
                    rec.charStatus.putAll(ev.charStatus);
                } else {
                    shouldPushOverlay = false;
                }
            }
        } else if ("help_kill".equals(ev.kind)) {
            int r = Math.max(1, currentRound);
            RoundLeakRecord rec = leakRecord(r);
            for (StrongholdWireDecoder.HelpKill hk : ev.helpKills) {
                String key = hk.instanceId + ":" + hk.isToken;
                if (rec.seenHelpKillKeys.add(key)) {
                    if (hk.killerUid >= 1 && hk.killerUid <= 4) rec.assistedBySeat[hk.killerUid]++;
                    if (hk.ownerUid >= 1 && hk.ownerUid <= 4) rec.coveredForSeat[hk.ownerUid]++;
                }
                mergeHelpKillRecord(rec, key, hk);
                if (hk.killerUid >= 1 && hk.killerUid <= 4) {
                    appendLog(
                        "assist:" + r + ":" + hk.instanceId + ":" + hk.isToken,
                        now, r, "assist", hk.killerUid, hk.ownerUid, hk.enemyId, 1, "协防兜底击杀"
                    );
                }
            }
        } else if ("help_finish".equals(ev.kind)) {
            if (ev.round >= 1 && ev.round <= 15) {
                if (ev.round > currentRound) currentRound = ev.round;
                RoundLeakRecord rec = leakRecord(ev.round);
                rec.helpSettled = true;
                int[] assistSeat = new int[5];
                int[] covSeat = new int[5];
                int[] escSeat = new int[5];
                for (StrongholdWireDecoder.HelpKill hk : ev.helpKills) {
                    String key = hk.instanceId + ":" + hk.isToken;
                    rec.seenHelpKillKeys.add(key);
                    mergeHelpKillRecord(rec, key, hk);
                    if (hk.killerUid >= 1 && hk.killerUid <= 4) assistSeat[hk.killerUid]++;
                    if (hk.ownerUid >= 1 && hk.ownerUid <= 4) covSeat[hk.ownerUid]++;
                    if (hk.enemyId != null && !hk.enemyId.isEmpty()) rec.escapeEnemyIds.putIfAbsent(key, hk.enemyId);
                    if (hk.killerUid >= 1 && hk.killerUid <= 4) {
                        appendLog(
                            "assist:" + ev.round + ":" + hk.instanceId + ":" + hk.isToken,
                            now, ev.round, "assist", hk.killerUid, hk.ownerUid, hk.enemyId, 1, "协防兜底击杀"
                        );
                    }
                }
                for (StrongholdWireDecoder.EscapedEnemy ee : ev.escapedEnemies) {
                    String eKey = ee.instanceId + ":" + ee.isToken;
                    if (ee.owner >= 1 && ee.owner <= 4) {
                        escSeat[ee.owner]++;
                        rec.escapeOwners.put(eKey, ee.owner);
                    }
                    if (ee.isSpecial) rec.escapeSpecial.put(eKey, Boolean.TRUE);
                    String eid = resolveEnemyId(ee.enemyId, ee.instanceId, ee.isToken);
                    if (!eid.isEmpty()) {
                        rec.escapeEnemyIds.put(eKey, eid);
                    }
                    if (ee.owner >= 1 && ee.owner <= 4) {
                        appendLog(
                            "esc:" + ev.round + ":" + ee.instanceId + ":" + ee.isToken,
                            now, ev.round, "escape", ee.owner, 0, eid, 1, "未兜住逃逸"
                        );
                    }
                }
                for (int s = 1; s <= 4; s++) {
                    rec.assistedBySeat[s] = Math.max(rec.assistedBySeat[s], assistSeat[s]);
                    rec.coveredForSeat[s] = Math.max(rec.coveredForSeat[s], covSeat[s]);
                    rec.escapedBySeat[s] = escSeat[s];
                    int minLeaked = rec.coveredForSeat[s] + rec.escapedBySeat[s];
                    if (minLeaked > rec.leakedBySeat[s]) rec.leakedBySeat[s] = minLeaked;
                }
                tryIdentifySelfSeatFromPendingEscapes();
            }
        }

        for (int seat : ev.finishedBySeat.keySet()) runtimeHp.put(seat, ev.hpBySeat.get(seat));
        boolean stateChanged = !playerGameStates.entrySet().containsAll(ev.gameStateBySeat.entrySet())
            || !playerConnStates.entrySet().containsAll(ev.connStateBySeat.entrySet())
            || !finishedBySeat.entrySet().containsAll(ev.finishedBySeat.entrySet());
        playerGameStates.putAll(ev.gameStateBySeat);
        playerConnStates.putAll(ev.connStateBySeat);
        // 半关闭流仍归档并识别本人退出，但尾包（包括会清局的 300）不是重连证据。
        if (selfSeat >= 1 && selfSeat <= 4 && playerConnStates.getOrDefault(selfSeat, 0) == 3) {
            overlayPresence = OverlayPresence.EXITED;
        } else if (!liveStream) {
            overlayPresence = prevPresence;
        } else if (!ev.fromRejoin && (ev.round <= 0 || ev.round >= currentRound)
                && (overlayPresence == OverlayPresence.SUSPECT || prevSeat != selfSeat
                    || ev.connStateBySeat.getOrDefault(selfSeat, 0) == 1)) {
            overlayPresence = OverlayPresence.NORMAL;
        }
        if (liveStream) ledger.accept(ev);
        if ("end".equals(phase) || overlayPresence == OverlayPresence.EXITED) {
            if (!ledger.closed) ledger.close();
            pendingTeam = null;
            ambiguousSpawnPreviews = null;
        } else {
            if (currentRound > prevRound || (ev.messageId == 300 && ev.stageSeed != 0)) pendingTeam = null;
            if (ambiguousSpawnPreviews != null && ("phase".equals(ev.kind) || "self_finish".equals(ev.kind)
                    || "help_finish".equals(ev.kind) || ("preparation".equals(ev.kind) && ev.round >= prevRound))) {
                // 同局只补空轮，不能覆盖场景或后续单波已确认的预告。
                mergeSpawns(ambiguousSpawnPreviews.stream().filter(sp -> !spawnPlanByRound.containsKey(sp.roundNumber))
                        .collect(Collectors.toList()));
                ambiguousSpawnPreviews = null;
            }
        }
        // 重启保留战报；首个活跃流事件即使只是重复的 310，也要刷新实时缓存。
        if (!sessionFresh && running && liveStream && overlayPresence != OverlayPresence.EXITED) {
            sessionFresh = true;
            shouldPushOverlay = true;
        }
        finishedBySeat.putAll(ev.finishedBySeat);
        for (int seat : ev.finishedBySeat.keySet()) {
            if (seatHp(seat) > 0) stateChanged |= eliminatedAt.remove(seat) != null;
            else if (seatHp(seat) == 0 && currentRound > 0 && Boolean.TRUE.equals(ev.finishedBySeat.get(seat))) {
                // 只按第一次确认的回合截断，保留淘汰当回合，不猜重连之前的历史。
                stateChanged |= eliminatedAt.putIfAbsent(seat, currentRound) == null;
            }
        }
        if ("phase".equals(ev.kind) || !ev.gameStateBySeat.isEmpty()) recordPrep(now);
        shouldPushOverlay |= stateChanged;
        shouldPushOverlay |= recordStacks(ev);
        for (Map.Entry<Integer, int[]> row : ev.reminders.entrySet()) {
            int s = row.getKey();
            if (!reminders.containsKey(s) || reminders.get(s)[0] <= row.getValue()[0]) {
                reminders.put(s, row.getValue());
                reminderSkills.put(s, ev.skillIdBySeat.getOrDefault(s, ""));
            }
        }
        if (currentRound != prevRound || selfSeat != prevSeat) selfShopGoods = Collections.emptyList();
        if (liveStream && selfSeat >= 1 && selfSeat <= 4 && ev.shopGoodsBySeat.containsKey(selfSeat)
                && (ev.round <= 0 || ev.round >= currentRound)) {
            List<ShopGoodSnapshot> goods = new ArrayList<>();
            for (int[] row : ev.shopGoodsBySeat.get(selfSeat)) {
                // 协议末位为冻结标记，购买后的槽位随完整货架替换移除。
                goods.add(shopGood(row[0], row[1], row[2]));
            }
            selfShopGoods = goods;
            awaitingFreshShelf = false;
            shouldPushOverlay = true;
        } else if (liveStream && (ev.squadSlotsBySeat.containsKey(selfSeat) || ev.ownBansReceived)) {
            refreshShopGoods();
        }
        if ("end".equals(phase)) selfShopGoods = Collections.emptyList();
        if (liveStream && currentRound > 0 && currentRound != prevRound && !"end".equals(phase)
                && overlayPresence == OverlayPresence.NORMAL) {
            try { OverlayService.notifyObservedRound(currentRound); } catch (Throwable ignored) {}
        }
        boolean localBoard = "board_position".equals(ev.kind) && ev.seat == selfSeat && selfSeat > 0;
        if (localBoard) selfBoardVersion++;
        // updateShopLevels 仅在棋子实例/ID 真正变化时替换该席 map，包括合成、升金和卖空。
        boolean urgent = overlayPresence != prevPresence || currentRound != prevRound || !phase.equals(prevPhase) || selfSeat != prevSeat
            || matchSerial != prevMatch || !modeId.equals(prevMode) || prevPieces != pieceIds.get(selfSeat)
            || !sameShelf(prevShelf, selfShopGoods) || ev.squadSlotsBySeat.containsKey(selfSeat);
        if (urgent || shouldPushOverlay || !counterOnly) stateVersion++;
        if (urgent || shouldPushOverlay) pushToOverlay(urgent);
        else LanHostServer.onCaptureUpdated();
        boolean localShop = ev.shopGoodsBySeat.containsKey(selfSeat)
            && ("phase".equals(ev.kind) || "preparation".equals(ev.kind)) && ev.round == currentRound;
        if ((localShop || localBoard) && selfSeat >= 1 && selfSeat <= 4 && currentRound >= 1
                && seatHp(selfSeat) != 0 && ("prep".equals(phase) || "special_prep".equals(phase))) {
            if (prepTrace.length() >= PREP_TRACE_MAX_FRAMES) {
                prepTraceTruncated = true;
            } else {
                try { updatePrepTrace(ev, localShop, monoNowMs); } catch (Throwable ignored) {}
            }
        }

    }

    private static void updatePrepTrace(StrongholdWireDecoder.Event ev, boolean localShop, long monoNowMs) {
        if (localShop) {
            traceGoods = new ArrayList<>(ev.shopGoodsBySeat.get(selfSeat));
            traceGoods.sort(Comparator.comparingInt(g -> g[0]));
            traceTraps = ev.trapsBySeat.getOrDefault(selfSeat, Collections.emptyMap());
            traceRefreshSeq = ev.refreshSeqBySeat.getOrDefault(selfSeat, 0);
            traceGoodsType = ev.goodsTypeBySeat.getOrDefault(selfSeat, 0);
            traceSpecialRefresh = ev.specialRefreshBySeat.getOrDefault(selfSeat, 0);
        }
        traceRawBonds = new ArrayList<>(localShop ? ev.rawShopBondsBySeat.getOrDefault(selfSeat,
            Collections.emptyList()) : ev.rawBonds);
        Collections.sort(traceRawBonds);
        recordPrepTraceFrame(monoNowMs);
    }

    private static void mergeHelpKillRecord(RoundLeakRecord rec, String key, StrongholdWireDecoder.HelpKill hk) {
        HelpKillRecord cur = rec.helpKillRecords.get(key);
        if (cur == null) {
            cur = new HelpKillRecord();
            rec.helpKillRecords.put(key, cur);
        }
        if (hk.killerUid >= 1 && hk.killerUid <= 4) cur.killerUid = hk.killerUid;
        if (hk.attackerInstId > 0) {
            cur.attackerInstId = hk.attackerInstId;
            cur.damageSrc = hk.damageSrc;
        }
        if (hk.ownerUid >= 1 && hk.ownerUid <= 4) {
            cur.ownerUid = hk.ownerUid;
        } else if (cur.ownerUid == 0) {
            Integer knownOwner = rec.escapeOwners.get(key);
            if (knownOwner != null && knownOwner >= 1 && knownOwner <= 4) cur.ownerUid = knownOwner;
        }
        if (hk.enemyId != null && !hk.enemyId.isEmpty()) {
            cur.enemyId = hk.enemyId;
        } else if (cur.enemyId.isEmpty()) {
            String knownEid = rec.escapeEnemyIds.get(key);
            if (knownEid != null && !knownEid.isEmpty()) cur.enemyId = knownEid;
        }
        if (hk.isSpecial || Boolean.TRUE.equals(rec.escapeSpecial.get(key))) {
            cur.isSpecial = true;
        }
    }

    private static void captureRoundSeatSnapshot(int roundNo, int seat) {
        if (roundNo < 1 || roundNo > 15 || seat < 1 || seat > 4) return;
        SeatBoardSnapshot snap = new SeatBoardSnapshot();
        snap.shopLevel = seatShopLevel(seat);
        Map<Integer, Integer> curPieces = pieceIds.get(seat);
        if (curPieces != null) snap.pieces.putAll(curPieces);
        Map<Integer, List<Integer>> curPieceEquips = pieceEquipsBySeat.get(seat);
        if (curPieceEquips != null) {
            for (Map.Entry<Integer, List<Integer>> e : curPieceEquips.entrySet()) {
                if (e.getValue() != null) snap.pieceEquips.put(e.getKey(), new ArrayList<>(e.getValue()));
            }
        }
        Map<Integer, Integer> curEquips = equipInstToIdentBySeat.get(seat);
        if (curEquips != null) snap.equipInstToIdent.putAll(curEquips);
        Map<Integer, Integer> curPos = positions.get(seat);
        if (curPos != null) snap.positions.putAll(curPos);
        Map<Integer, int[]> curMeta = posMeta.get(seat);
        if (curMeta != null) {
            for (Map.Entry<Integer, int[]> e : curMeta.entrySet()) {
                if (e.getValue() != null && e.getValue().length == 2) {
                    snap.posMeta.put(e.getKey(), new int[] { e.getValue()[0], e.getValue()[1] });
                }
            }
        }
        snap.bonds = getSeatBonds(seat);
        if (snap.pieces.isEmpty() && snap.positions.isEmpty() && snap.bonds.isEmpty() && snap.shopLevel <= 0) {
            return;
        }
        roundLineupSnapshots.computeIfAbsent(roundNo, k -> new LinkedHashMap<>()).put(seat, snap);
    }

    private static String lookupDiyCharIdForChess(int seat, String chessId, boolean ownOnly) {
        if (chessId == null || chessId.isEmpty()) return "";
        String base = stripChessGrade(chessId);
        List<StrongholdWireDecoder.SquadSlot> own = squadSlotsBySeat.get(seat);
        String bannedFallback = "";
        if (own != null) {
            for (StrongholdWireDecoder.SquadSlot s : own) {
                if (!s.charId.isEmpty() && (chessId.equals(s.chessId) || base.equals(stripChessGrade(s.chessId)))) {
                    if (!s.isBanned) return s.charId;
                    if (bannedFallback.isEmpty()) bannedFallback = s.charId;
                }
            }
            if (!bannedFallback.isEmpty()) return bannedFallback;
        }
        if (ownOnly) return "";
        for (Map.Entry<Integer, List<StrongholdWireDecoder.SquadSlot>> entry : squadSlotsBySeat.entrySet()) {
            if (entry.getKey() == seat || entry.getValue() == null) continue;
            for (StrongholdWireDecoder.SquadSlot s : entry.getValue()) {
                if (!s.charId.isEmpty() && (chessId.equals(s.chessId) || base.equals(stripChessGrade(s.chessId)))) {
                    if (!s.isBanned) return s.charId;
                    if (bannedFallback.isEmpty()) bannedFallback = s.charId;
                }
            }
        }
        return bannedFallback;
    }

    private static boolean isSoloMode(String mode) {
        return mode.startsWith("mode_single_") || "mode_solo_stage".equals(mode) || "mode_training_2".equals(mode);
    }

    private static List<String> cardCovenants(int ident, StrongholdWireDecoder.SquadSlot own) {
        List<String> covenants = new ArrayList<>();
        if (own != null) for (String id : own.bonds) {
            String name = StrongholdEnemyCatalog.covenantName(id);
            if (name != null && !covenants.contains(name)) covenants.add(name);
        }
        return covenants.isEmpty() ? StrongholdEnemyCatalog.covenantsForIdent(ident) : Collections.unmodifiableList(covenants);
    }

    private static boolean explicitlyBlocked(StrongholdWireDecoder.SquadSlot own, List<String> covenants) {
        return (own != null && own.isBanned) || (!covenants.isEmpty() && bannedCovenants.containsAll(covenants));
    }

    // 单人牌库由本席开放槽和已购棋子构成；仅有目录条目不能证明本局可抽。
    private static boolean soloDrawable(int ident, String name, Set<String> seenCards) {
        String charId = StrongholdEnemyCatalog.charIdForIdent(ident);
        StrongholdWireDecoder.SquadSlot own = matchOwnSquadSlot(selfSeat, charId,
            StrongholdEnemyCatalog.chessIdForIdent(ident), name);
        return (own != null || seenCards.contains(charId)) && !explicitlyBlocked(own, cardCovenants(ident, own));
    }

    // Resolve the few actual cards on shelf/roster updates, never in the draw loop.
    private static ShopGoodSnapshot shopGood(int slot, int price, int ident) {
        String[] meta = resolvePieceMeta(selfSeat, ident, true);
        boolean equip = "EQUIP".equals(StrongholdEnemyCatalog.itemTypeForIdent(ident))
            || meta[0].startsWith("chess_equip_") || meta[0].startsWith("chess_item_")
            || !StrongholdEnemyCatalog.trapIdForIdent(ident).isEmpty();
        if (equip) return new ShopGoodSnapshot(slot, price, ident, false, meta[1], meta[0], meta[2], true);
        StrongholdWireDecoder.SquadSlot own = matchOwnSquadSlot(selfSeat, meta[1], meta[0], meta[2]);
        List<String> covenants = cardCovenants(ident, own);
        boolean unavailable = own != null && own.isBanned;
        if (isSoloMode(modeId)) {
            unavailable = explicitlyBlocked(own, covenants);
        } else {
            for (List<Integer> ids : rawBans.values()) if (ids.contains(ident)) { unavailable = true; break; }
        }
        return new ShopGoodSnapshot(slot, price, ident, false, meta[1], meta[0], meta[2], false,
            covenants, unavailable);
    }

    private static void refreshShopGoods() {
        if (awaitingFreshShelf || selfShopGoods.isEmpty()) return;
        List<ShopGoodSnapshot> next = new ArrayList<>(selfShopGoods.size());
        for (ShopGoodSnapshot good : selfShopGoods) next.add(shopGood(good.slot, good.price, good.identifier));
        selfShopGoods = next;
    }

    private static StrongholdWireDecoder.SquadSlot matchOwnSquadSlot(int seat, String charId, String chessId, String name) {
        List<StrongholdWireDecoder.SquadSlot> own = squadSlotsBySeat.get(seat);
        if (own == null || own.isEmpty()) return null;
        String cleanChar = charId != null ? charId.trim() : "";
        boolean hasRealChar = !cleanChar.isEmpty() && !cleanChar.startsWith("piece_");
        String cleanChess = chessId != null ? chessId.trim() : "";
        String baseChess = !cleanChess.isEmpty() ? stripChessGrade(cleanChess) : "";
        String cleanName = name != null ? name.trim() : "";

        // DIY operators may occupy several tiers with different bonds and ban flags.
        // Prefer the actual chess ID, then its normal/golden counterpart, then the operator.
        if (!cleanChess.isEmpty()) {
            StrongholdWireDecoder.SquadSlot grade = null;
            for (StrongholdWireDecoder.SquadSlot s : own) {
                if (hasRealChar && !s.charId.isEmpty() && !cleanChar.equals(s.charId)) continue;
                if (cleanChess.equals(s.chessId)) return s;
                if (grade == null && !s.chessId.isEmpty() && baseChess.equals(stripChessGrade(s.chessId))) grade = s;
            }
            if (grade != null) return grade;
        }
        if (hasRealChar) {
            for (StrongholdWireDecoder.SquadSlot s : own) if (cleanChar.equals(s.charId)) return s;
        }
        if (!cleanName.isEmpty()) {
            String normTarget = StrongholdEnemyCatalog.normalizeOperatorName(cleanName);
            for (StrongholdWireDecoder.SquadSlot s : own) {
                if (hasRealChar && !s.charId.isEmpty() && !cleanChar.equals(s.charId)) continue;
                String sName = resolveNameByCharId(s.charId);
                if (!sName.isEmpty() && normTarget.equals(StrongholdEnemyCatalog.normalizeOperatorName(sName))) {
                    return s;
                }
            }
        }
        return null;
    }

    private static String resolveNameByCharId(String charId) {
        if (charId == null || charId.isEmpty()) return "";
        String catalogName = StrongholdEnemyCatalog.operatorName(charId);
        if (!catalogName.isEmpty()) return catalogName;
        for (Map<Integer, Integer> seatMap : pieceHistoryBySeat.values()) {
            for (Integer ident : seatMap.values()) {
                if (ident != null && charId.equals(StrongholdEnemyCatalog.charIdForIdent(ident))) {
                    String n = StrongholdEnemyCatalog.nameForIdent(ident);
                    if (!n.isEmpty()) return n;
                }
            }
        }
        for (int ident = 0; ident <= 620; ident++) {
            if (charId.equals(StrongholdEnemyCatalog.charIdForIdent(ident))) {
                String n = StrongholdEnemyCatalog.nameForIdent(ident);
                if (!n.isEmpty()) return n;
            }
        }
        return "";
    }

    private static String[] resolvePieceMeta(int seat, int ident) {
        return resolvePieceMeta(seat, ident, false);
    }

    private static String[] resolvePieceMeta(int seat, int ident, boolean ownOnly) {
        String chessId = StrongholdEnemyCatalog.chessIdForIdent(ident);
        String charId = StrongholdEnemyCatalog.charIdForIdent(ident);
        String name = StrongholdEnemyCatalog.nameForIdent(ident);
        if (charId.isEmpty() && !chessId.isEmpty()) {
            charId = lookupDiyCharIdForChess(seat, chessId, ownOnly);
        }
        if (name.isEmpty() && !charId.isEmpty()) {
            name = resolveNameByCharId(charId);
        }
        int tier = parseTierFromChessId(chessId);
        boolean isGolden = chessId.endsWith("_b");
        return new String[] { chessId, charId, name, String.valueOf(tier), isGolden ? "1" : "0" };
    }

    private static Integer findSeatInstanceIdent(int seat, int instId, int roundNo, boolean includeEquips) {
        if (seat < 1 || seat > 4 || instId <= 0) return null;
        List<Integer> roundsDesc = new ArrayList<>(roundLineupSnapshots.keySet());
        Collections.sort(roundsDesc, Collections.reverseOrder());
        for (int r : roundsDesc) {
            if (roundNo > 0 && r > roundNo) continue;
            Map<Integer, SeatBoardSnapshot> rm = roundLineupSnapshots.get(r);
            SeatBoardSnapshot snap = rm != null ? rm.get(seat) : null;
            if (snap != null && snap.pieces.containsKey(instId)) return snap.pieces.get(instId);
        }
        Map<Integer, Integer> cur = pieceIds.get(seat);
        if (cur != null && cur.containsKey(instId)) return cur.get(instId);
        Map<Integer, Integer> hist = pieceHistoryBySeat.get(seat);
        if (hist != null && hist.containsKey(instId)) return hist.get(instId);
        if (includeEquips) {
            for (int r : roundsDesc) {
                if (roundNo > 0 && r > roundNo) continue;
                Map<Integer, SeatBoardSnapshot> rm = roundLineupSnapshots.get(r);
                SeatBoardSnapshot snap = rm != null ? rm.get(seat) : null;
                if (snap != null && snap.equipInstToIdent.containsKey(instId)) return snap.equipInstToIdent.get(instId);
            }
            Map<Integer, Integer> eq = equipInstToIdentBySeat.get(seat);
            if (eq != null && eq.containsKey(instId)) return eq.get(instId);
        }
        return null;
    }

    private static int findUniquePieceSeat(int instId) {
        int found = 0;
        for (int s = 1; s <= 4; s++) {
            Map<Integer, Integer> hist = pieceHistoryBySeat.get(s);
            Map<Integer, Integer> cur = pieceIds.get(s);
            boolean has = (hist != null && hist.containsKey(instId)) || (cur != null && cur.containsKey(instId));
            if (has) {
                if (found != 0) return 0;
                found = s;
            }
        }
        return found;
    }

    private static SelfPeakSummary computeSelfOperatorPeaks() throws org.json.JSONException {
        Map<Integer, Map<Integer, int[]>> merged = new java.util.TreeMap<>();
        for (Map.Entry<Integer, Map<Integer, int[]>> e : selfBattlePeaksByRound.entrySet()) {
            int r = e.getKey();
            if (r < 1 || r > 15 || e.getValue() == null) continue;
            Map<Integer, int[]> copy = new HashMap<>();
            for (Map.Entry<Integer, int[]> ie : e.getValue().entrySet()) {
                int[] v = ie.getValue();
                if (v != null && v.length >= 2 && v[0] > 0) copy.put(ie.getKey(), new int[] { v[0], v[1] });
            }
            if (!copy.isEmpty()) merged.put(r, copy);
        }
        for (Map.Entry<Integer, RoundLeakRecord> e : leaksByRound.entrySet()) {
            int r = e.getKey();
            RoundLeakRecord rec = e.getValue();
            if (r < 1 || r > 15 || rec == null || rec.charInfo.isEmpty()) continue;
            Map<Integer, int[]> target = merged.computeIfAbsent(r, k -> new HashMap<>());
            for (Map.Entry<Integer, int[]> ie : rec.charInfo.entrySet()) {
                int[] v = ie.getValue();
                if (v == null || v.length < 2 || v[0] <= 0) continue;
                int[] cur = target.get(ie.getKey());
                if (cur == null || v[0] > cur[0] || (v[0] == cur[0] && v[1] > cur[1])) {
                    target.put(ie.getKey(), new int[] { v[0], v[1] });
                }
            }
        }

        Map<Integer, int[]> peaksByInst = new HashMap<>();
        class OpPeak {
            String charId = "";
            String name = "";
            int peakAtk;
            int peakSpd;
            int peakRound;
            final Map<Integer, int[]> rounds = new java.util.TreeMap<>();
        }
        Map<String, OpPeak> byOp = new LinkedHashMap<>();

        for (Map.Entry<Integer, Map<Integer, int[]>> re : merged.entrySet()) {
            int rno = re.getKey();
            for (Map.Entry<Integer, int[]> ie : re.getValue().entrySet()) {
                int instId = ie.getKey();
                int atk = ie.getValue()[0];
                int spd = ie.getValue()[1];
                if (atk <= 0) continue;
                int[] ip = peaksByInst.get(instId);
                if (ip == null || atk > ip[0] || (atk == ip[0] && spd > ip[1])) {
                    peaksByInst.put(instId, new int[] { atk, spd, rno });
                }
                int seat = (selfSeat >= 1 && selfSeat <= 4) ? selfSeat : findUniquePieceSeat(instId);
                if (seat < 1 || seat > 4) continue;
                Integer ident = findSeatInstanceIdent(seat, instId, rno, false);
                if (ident == null) continue;
                String[] meta = resolvePieceMeta(seat, ident);
                String charId = meta[1];
                String name = !meta[2].isEmpty() ? meta[2] : charId;
                if (charId.isEmpty() && name.isEmpty()) continue;
                String opKey = !charId.isEmpty() ? charId : name;
                OpPeak op = byOp.get(opKey);
                if (op == null) {
                    op = new OpPeak();
                    op.charId = charId;
                    op.name = name;
                    op.peakAtk = atk;
                    op.peakSpd = spd;
                    op.peakRound = rno;
                    op.rounds.put(rno, new int[] { atk, spd });
                    byOp.put(opKey, op);
                } else {
                    if (op.charId.isEmpty() && !charId.isEmpty()) op.charId = charId;
                    if ((op.name.isEmpty() || op.name.equals(op.charId)) && !name.isEmpty()) op.name = name;
                    int[] rCur = op.rounds.get(rno);
                    if (rCur == null || atk > rCur[0] || (atk == rCur[0] && spd > rCur[1])) {
                        op.rounds.put(rno, new int[] { atk, spd });
                    }
                    if (atk > op.peakAtk || (atk == op.peakAtk && spd > op.peakSpd)) {
                        op.peakAtk = atk;
                        op.peakSpd = spd;
                        op.peakRound = rno;
                    }
                }
            }
        }

        List<OpPeak> sorted = new ArrayList<>(byOp.values());
        Collections.sort(sorted, (a, b) -> {
            int c = Integer.compare(b.peakAtk, a.peakAtk);
            return c != 0 ? c : a.name.compareTo(b.name);
        });
        JSONArray arr = new JSONArray();
        Map<String, int[]> peaksByChar = new HashMap<>();
        Map<String, int[]> peaksByName = new HashMap<>();
        for (OpPeak op : sorted) {
            JSONArray series = new JSONArray();
            for (Map.Entry<Integer, int[]> se : op.rounds.entrySet()) {
                series.put(new JSONArray().put(se.getKey()).put(se.getValue()[0]).put(se.getValue()[1]));
            }
            arr.put(new JSONObject()
                .put("char_id", op.charId)
                .put("name", op.name)
                .put("peak_atk", op.peakAtk)
                .put("peak_atk_speed", op.peakSpd)
                .put("peak_round", op.peakRound)
                .put("series", series));
            int[] tuple = new int[] { op.peakAtk, op.peakSpd, op.peakRound };
            if (!op.charId.isEmpty()) peaksByChar.put(op.charId, tuple);
            if (!op.name.isEmpty()) peaksByName.put(op.name, tuple);
        }
        return new SelfPeakSummary(arr, peaksByChar, peaksByName, peaksByInst);
    }

    private static JSONArray assistKillsByOperator(int roundNo, RoundLeakRecord rec) throws org.json.JSONException {
        JSONArray rows = new JSONArray();
        if (rec == null || rec.helpKillRecords.isEmpty()) return rows;
        class Agg {
            int seat;
            String name;
            String charId;
            boolean isGolden;
            int kills;
            int eliteKills;
            final Set<Integer> victims = new java.util.TreeSet<>();
        }
        Map<String, Agg> map = new LinkedHashMap<>();
        for (HelpKillRecord hk : rec.helpKillRecords.values()) {
            if (hk.killerUid < 1 || hk.killerUid > 4 || hk.attackerInstId <= 0) continue;
            Integer ident = findSeatInstanceIdent(hk.killerUid, hk.attackerInstId, roundNo, true);
            if (ident == null) continue;
            String[] meta = resolvePieceMeta(hk.killerUid, ident);
            String trapId = StrongholdEnemyCatalog.trapIdForIdent(ident);
            String effCharId = !meta[1].isEmpty() ? meta[1] : (!trapId.isEmpty() ? trapId : meta[0]);
            String name = meta[2];
            if (effCharId.isEmpty() || name.isEmpty()) continue;
            boolean isGolden = "1".equals(meta[4]);
            String aggKey = hk.killerUid + "|" + effCharId;
            Agg a = map.get(aggKey);
            if (a == null) {
                a = new Agg();
                a.seat = hk.killerUid;
                a.name = name;
                a.charId = effCharId;
                a.isGolden = isGolden;
                map.put(aggKey, a);
            } else if (isGolden) {
                a.isGolden = true;
            }
            a.kills++;
            if (hk.isSpecial || StrongholdEnemyCatalog.enemyPower(hk.enemyId) >= 50000.0) a.eliteKills++;
            if (hk.ownerUid >= 1 && hk.ownerUid <= 4 && hk.ownerUid != hk.killerUid) {
                a.victims.add(hk.ownerUid);
            }
        }
        List<Agg> sorted = new ArrayList<>(map.values());
        Collections.sort(sorted, (x, y) -> {
            int c = Integer.compare(y.kills, x.kills);
            if (c != 0) return c;
            c = Integer.compare(y.eliteKills, x.eliteKills);
            if (c != 0) return c;
            c = Integer.compare(x.seat, y.seat);
            return c != 0 ? c : x.name.compareTo(y.name);
        });
        for (Agg a : sorted) {
            rows.put(new JSONObject()
                .put("seat", a.seat)
                .put("name", a.name)
                .put("char_id", a.charId)
                .put("is_golden", a.isGolden)
                .put("kills", a.kills)
                .put("elite_kills", a.eliteKills)
                .put("victim_seats", new JSONArray(a.victims)));
        }
        return rows;
    }

    private static JSONArray bondsToJsonArray(List<BondStatus> bonds, boolean includeThreshold) throws org.json.JSONException {
        JSONArray arr = new JSONArray();
        if (bonds == null) return arr;
        for (BondStatus bs : bonds) {
            if (bs == null) continue;
            String bid = !bs.bondId.isEmpty() ? bs.bondId : bondIdForCovenantName(bs.name);
            JSONObject obj = new JSONObject()
                .put("bond_id", bid)
                .put("name", bs.name)
                .put("active", bs.active)
                .put("count", bs.opCount)
                .put("base_stacks", bs.baseStacks)
                .put("temp_stacks", bs.tempStacks)
                .put("stacks", bs.stacks);
            if (includeThreshold) obj.put("threshold", bs.threshold);
            arr.put(obj);
        }
        return arr;
    }

    private static JSONObject roundLineupsJson() throws org.json.JSONException {
        JSONObject out = new JSONObject();
        List<Integer> rounds = new ArrayList<>(roundLineupSnapshots.keySet());
        Collections.sort(rounds);
        for (int r : rounds) {
            Map<Integer, SeatBoardSnapshot> seatsMap = roundLineupSnapshots.get(r);
            if (seatsMap == null || seatsMap.isEmpty()) continue;
            JSONObject perSeat = new JSONObject();
            List<Integer> seatKeys = new ArrayList<>(seatsMap.keySet());
            Collections.sort(seatKeys);
            for (int seat : seatKeys) {
                SeatBoardSnapshot snap = seatsMap.get(seat);
                if (snap == null) continue;
                boolean hasPacked = StrongholdWireDecoder.hasPackedBoardPositions(snap.positions);
                JSONArray deployedArr = new JSONArray();
                JSONArray benchArr = new JSONArray();
                for (Map.Entry<Integer, Integer> pe : snap.pieces.entrySet()) {
                    int inst = pe.getKey();
                    int ident = pe.getValue();
                    String[] meta = resolvePieceMeta(seat, ident);
                    String charId = !meta[1].isEmpty() ? meta[1] : ("piece_" + ident);
                    String name = !meta[2].isEmpty() ? meta[2] : ("干员 #" + ident);
                    int tier = Integer.parseInt(meta[3]);
                    boolean isGolden = "1".equals(meta[4]);
                    Integer posObj = snap.positions.get(inst);
                    if (StrongholdWireDecoder.isDeployedPosition(posObj, hasPacked)) {
                        JSONArray eqNames = new JSONArray();
                        List<Integer> eqInsts = snap.pieceEquips.get(inst);
                        if (eqInsts != null) {
                            for (Integer eqInst : eqInsts) {
                                if (eqInst == null) continue;
                                Integer eqIdent = snap.equipInstToIdent.get(eqInst);
                                if (eqIdent == null) continue;
                                String eqName = StrongholdEnemyCatalog.nameForIdent(eqIdent);
                                if (eqName != null && !eqName.isEmpty()) eqNames.put(eqName);
                            }
                        }
                        JSONObject unit = new JSONObject()
                            .put("name", name)
                            .put("char_id", charId)
                            .put("tier", tier)
                            .put("is_golden", isGolden)
                            .put("position", posObj.intValue());
                        int[] pm = snap.posMeta.get(inst);
                        if (pm != null && pm.length == 2) {
                            unit.put("pos_meta", new JSONArray().put(pm[0]).put(pm[1]));
                        }
                        unit.put("equip_names", eqNames);
                        deployedArr.put(unit);
                    } else {
                        benchArr.put(name);
                    }
                }
                JSONArray bondsArr = new JSONArray();
                for (BondStatus bs : snap.bonds) {
                    if (bs == null) continue;
                    String bid = !bs.bondId.isEmpty() ? bs.bondId : bondIdForCovenantName(bs.name);
                    bondsArr.put(new JSONObject()
                        .put("bond_id", bid)
                        .put("name", bs.name)
                        .put("count", bs.opCount)
                        .put("stacks", bs.stacks)
                        .put("active", bs.active));
                }
                if (deployedArr.length() == 0 && benchArr.length() == 0 && bondsArr.length() == 0 && snap.shopLevel <= 0) {
                    continue;
                }
                perSeat.put(String.valueOf(seat), new JSONObject()
                    .put("shop_level", snap.shopLevel)
                    .put("deployed", deployedArr)
                    .put("bench", benchArr)
                    .put("active_bonds", bondsArr));
            }
            if (perSeat.length() > 0) {
                out.put(String.valueOf(r), perSeat);
            }
        }
        return out;
    }

    private static void recordKillOperators(RoundLeakRecord round, StrongholdWireDecoder.Event ev) {
        Map<Integer, Integer> ids = pieceIds.get(selfSeat);
        if (ids == null) return;
        for (Map.Entry<Integer, Integer> kill : ev.selfKillAttackers.entrySet()) {
            Integer operator = ids.get(kill.getValue());
            if (operator != null) round.killOperators.put(kill.getKey(), operator);
        }
    }

    private static JSONArray killsByOperator(RoundLeakRecord round) throws org.json.JSONException {
        Map<String, Integer> counts = new HashMap<>();
        Map<String, String> names = new HashMap<>();
        for (int id : round.killOperators.values()) {
            String cid = StrongholdEnemyCatalog.charIdForIdent(id);
            if (cid == null || cid.isEmpty()) continue;
            counts.merge(cid, 1, Integer::sum);
            names.put(cid, StrongholdEnemyCatalog.nameForIdent(id));
        }
        List<String> order = new ArrayList<>(counts.keySet());
        Collections.sort(order, (a, b) -> {
            int cmp = Integer.compare(counts.get(b), counts.get(a));
            return cmp != 0 ? cmp : a.compareTo(b);
        });
        JSONArray rows = new JSONArray();
        for (String cid : order) rows.put(new JSONObject().put("char_id", cid)
            .put("operator_name", names.get(cid)).put("kills", counts.get(cid)));
        return rows;
    }

    private static boolean applyBossSteps(StrongholdWireDecoder.Event ev, boolean uplink, long now) {
        boolean changed = false;
        for (StrongholdWireDecoder.Step step : ev.steps) {
            if (uplink) {
                bossFrames.uplinkSeqs.add(step.seq);
                if (step.seq > 0 && step.seq <= 36000) {
                    bossFrames.maxStepSeq = Math.max(bossFrames.maxStepSeq, step.seq);
                }
            } else if (step.seq > 0 && step.seq <= 36000) {
                changed |= bossFrames.observedStepSeqs.add(step.seq);
                bossFrames.maxStepSeq = Math.max(bossFrames.maxStepSeq, step.seq);
            }
            boolean stepHadDamage = false;
            boolean stepProvedZeroDamage = false;
            for (int i = 0; i < step.ops.size(); i++) {
                int op = step.ops.get(i);
                List<Integer> p = step.params.get(i);
                long order = ((long)step.seq << 32) + i;
                if (uplink) {
                    if (op != 3 || p.size() != 4) continue;
                    int damage = p.get(0), seat = p.get(3);
                    if (seat >= 1 && seat <= 4 && damage > 0 && damage < 20000000
                            && bossFrames.hitFrames.add(step.seq + ":" + ev.seat + ":" + i + ":" + p)) {
                        bossFrames.uplink.merge(seat, damage, Integer::sum);
                        bossFrames.hits.merge(new BossHitKey(seat, p.get(1), p.get(2)), (long) damage, Long::sum);
                        bossFrames.noteCombatDamage(step.seq);
                        if (bossCombatStartMs == 0) bossCombatStartMs = now;
                        stepHadDamage = true;
                        changed = true;
                    }
                } else if (op == 8 && p.size() >= 2) {
                    int hp = p.get(0), group = p.get(1);
                    if (hp >= 0 && bossMaxHp > 0) {
                        if (hp < bossMaxHp) {
                            stepHadDamage = true;
                            bossFrames.noteCombatDamage(step.seq);
                            if (bossCombatStartMs == 0) bossCombatStartMs = now;
                        } else if (hp == bossMaxHp) {
                            stepProvedZeroDamage = true;
                        }
                    }
                    boolean earlierKill = hp == 0 && step.seq > 0 && step.seq < bossFrames.killSeq;
                    if (earlierKill || (order >= bossFrames.liveHpOrder && hp >= 0 && (bossMaxHp <= 0 || hp <= bossMaxHp))) {
                        bossFrames.liveHpOrder = Math.max(order, bossFrames.liveHpOrder);
                        if (hp == 0) {
                            bossDefeated = true;
                            defeatedBossRounds.add(bossRoundNumber);
                            bossFrames.noteKill(step.seq);
                            if (bossCombatEndMs == 0) bossCombatEndMs = now;
                        }
                        bossFrames.liveHp = defeatedBossRounds.contains(bossRoundNumber) ? 0 : hp;
                        bossFrames.noteProgress(now, false, step.seq);
                        changed = true;
                    }
                    if (group == 1 || group == 2) {
                        Set<Integer> acked = bossFrames.acks.computeIfAbsent(group, k -> new HashSet<>());
                        for (int j = 2; j < p.size(); j++) if (p.get(j) >= 0) acked.add(p.get(j));
                    }
                } else if (op == 9 && p.size() >= 2 && order > bossFrames.countdownOrder) {
                    bossFrames.countdown = Math.max(0, p.get(0));
                    bossFrames.cleared = Math.max(0, p.get(1));
                    bossFrames.countdownOrder = order;
                    if (bossFrames.countdown >= 115 && step.seq > 0 && step.seq <= 80) {
                        stepProvedZeroDamage = true;
                    }
                    changed = true;
                } else if (op == 20 && !p.isEmpty() && p.size() % 3 == 0 && order > bossFrames.rankOrder) {
                    for (int k = 2; k < p.size(); k += 3) {
                        if (p.get(k) > 0) {
                            stepHadDamage = true;
                            bossFrames.noteCombatDamage(step.seq);
                            if (bossCombatStartMs == 0) bossCombatStartMs = now;
                            break;
                        }
                    }
                    bossFrames.official = p;
                    bossFrames.rankOrder = order;
                    bossFrames.noteProgress(now, true, step.seq);
                    changed = true;
                }
            }
            if (uplink && stepHadDamage) bossFrames.noteProgress(now, false, 0);
            if (!uplink && step.seq > 0 && step.seq <= 36000 && !stepHadDamage
                    && (stepProvedZeroDamage
                        || (bossFrames.combatStartSeq == 0 && step.seq <= 30)
                        || (bossFrames.zeroDamageSeq > 0 && (bossFrames.combatStartSeq == 0 || step.seq < bossFrames.combatStartSeq)))) {
                bossFrames.notePreCombat(step.seq);
            }
        }
        return changed;
    }

    private static boolean updateShopLevels(StrongholdWireDecoder.Event ev) {
        positions.putAll(ev.positions);
        posMeta.putAll(ev.posMeta);
        // 仅已确认的单人模式可回退到 1P；多人局首个 306 可能来自队友。
        if (selfSeat == 0 && ev.pieceIds.containsKey(1) && isSoloMode(modeId)) {
            assignSelfSeat(1);
        }
        boolean changed = false;
        for (Map.Entry<Integer, Map<Integer, Integer>> se : ev.pieceIds.entrySet()) {
            int seat = se.getKey();
            Map<Integer, Integer> next = se.getValue();
            if (seat < 1 || seat > 4 || next == null || next.equals(pieceIds.get(seat))) continue;
            pieceIds.put(seat, new HashMap<>(next));
            changed = true;
            if (!next.isEmpty()) pieceHistoryBySeat.computeIfAbsent(seat, k -> new HashMap<>()).putAll(next);
        }
        pieceEquipsBySeat.putAll(ev.pieceEquipsBySeat);
        equipInstToIdentBySeat.putAll(ev.equipInstToIdentBySeat);
        for (Map.Entry<Integer, String> sk : ev.skillIdBySeat.entrySet()) {
            if (sk.getKey() >= 1 && sk.getKey() <= 4 && sk.getValue() != null && !sk.getValue().isEmpty()) {
                skillIdBySeat.put(sk.getKey(), sk.getValue());
            }
        }
        for (Map.Entry<Integer, Integer> level : ev.runtimeShopLevels.entrySet())
            if (level.getValue() > 0) ev.shopLevelBySeat.put(level.getKey(), level.getValue());
        long now = System.currentTimeMillis();
        int r = ev.round > 0 ? ev.round : Math.max(1, currentRound);
        for (Map.Entry<Integer, Integer> e : ev.shopLevelBySeat.entrySet()) {
            int s = e.getKey();
            int lv = e.getValue() != null ? e.getValue() : 0;
            if (s >= 1 && s <= 4 && lv >= 1 && lv <= 6) {
                if (r < currentRound && shopLevelBySeat.containsKey(s)) continue;
                Integer prev = shopLevelBySeat.put(s, lv);
                if (!Integer.valueOf(lv).equals(prev)) {
                    changed = true;
                }
                if ((prev != null && lv > prev) || (prev == null && lv >= 2)) {
                    String fromTxt = prev != null ? (prev + "本 → " + lv + "本") : ("升至 " + lv + "本");
                    appendLog("tier:" + s + ":" + lv, now, r, "tier", s, 0, "", lv, fromTxt);
                }
            }
        }
        if (updateSeatBonds(ev)) changed = true;
        int snapRound = ev.round > 0 ? ev.round : currentRound;
        if (snapRound >= 1 && snapRound <= 15) {
            Set<Integer> touchedSeats = new HashSet<>();
            touchedSeats.addAll(ev.pieceIds.keySet());
            touchedSeats.addAll(ev.positions.keySet());
            touchedSeats.addAll(ev.wireBondsBySeat.keySet());
            for (int seat : touchedSeats) {
                if (seat >= 1 && seat <= 4) captureRoundSeatSnapshot(snapRound, seat);
            }
        }
        return changed;
    }

    private static List<String> lookupUnitBonds(Map<String, List<String>> ownMap, String chessId, String charId) {
        if (ownMap != null) {
            List<String> hit = !chessId.isEmpty() ? ownMap.get(chessId) : null;
            if (hit == null && !charId.isEmpty()) hit = ownMap.get(charId);
            if (hit != null) return hit;
        }
        for (Map<String, List<String>> otherMap : squadBondsBySeat.values()) {
            if (otherMap == null || otherMap == ownMap) continue;
            List<String> hit = !chessId.isEmpty() ? otherMap.get(chessId) : null;
            if (hit == null && !charId.isEmpty()) hit = otherMap.get(charId);
            if (hit != null) return hit;
        }
        return null;
    }

    private static List<String> resolveUnitNativeCovenants(int ident, Map<String, List<String>> squadMap, String chessId, String charId) {
        List<String> out = new ArrayList<>();
        List<String> unitBonds = !squadBondsBySeat.isEmpty() ? lookupUnitBonds(squadMap, chessId, charId) : null;
        if (unitBonds != null && !unitBonds.isEmpty()) {
            for (String bId : unitBonds) {
                String cn = StrongholdEnemyCatalog.covenantName(bId);
                if (cn != null && !out.contains(cn)) out.add(cn);
            }
        }
        if (!out.isEmpty()) return out;
        List<String> refCovs = StrongholdEnemyCatalog.covenantsForIdent(ident);
        if (refCovs != null && !refCovs.isEmpty()) {
            for (String cn : refCovs) {
                if (cn != null && !cn.isEmpty() && !out.contains(cn)) out.add(cn);
            }
        }
        return out;
    }

    private static String resolveUnitDedupKey(int ident, String charId, String chessId) {
        if (charId != null && !charId.isEmpty()) return charId;
        if (chessId != null && !chessId.isEmpty()) return chessId;
        String opNorm = StrongholdEnemyCatalog.normalizeOperatorName(StrongholdEnemyCatalog.nameForIdent(ident));
        return !opNorm.isEmpty() ? opNorm : ("#" + ident);
    }

    private static boolean bondListsEqual(List<BondStatus> a, List<BondStatus> b) {
        if (a == b) return true;
        if (a == null || b == null || a.size() != b.size()) return false;
        for (int i = 0; i < a.size(); i++) {
            BondStatus x = a.get(i);
            BondStatus y = b.get(i);
            if (x.count != y.count || x.opCount != y.opCount || x.baseStacks != y.baseStacks
                || x.tempStacks != y.tempStacks || x.stacks != y.stacks
                || x.active != y.active || !x.name.equals(y.name) || !x.bondId.equals(y.bondId)) {
                return false;
            }
        }
        return true;
    }

    private static boolean updateSeatBonds(StrongholdWireDecoder.Event ev) {
        if (ev.wireBondsBySeat.isEmpty()
            && ev.deployedPiecesBySeat.isEmpty()
            && ev.benchPiecesBySeat.isEmpty()
            && ev.deployedChessBySeat.isEmpty()
            && ev.equipIdentsBySeat.isEmpty()) {
            return false;
        }
        boolean changed = false;
        for (int s = 1; s <= 4; s++) {
            List<StrongholdWireDecoder.WireBond> wireBonds = ev.wireBondsBySeat.get(s);
            if (wireBonds != null) {
                // In a scene, a preparation can refer to a different round
                // from the scene header. The last observation supplies this list.
                int round = ev.round > 0 ? ev.round : currentRound;
                for (StrongholdWireDecoder.BondObservation obs : ev.bondObservations) {
                    if (obs.seat == s && obs.round > 0) round = obs.round;
                }
                if (round < bondRoundBySeat[s]) continue;
                boolean sameRound = round > 0 && round == bondRoundBySeat[s];
                if (sameRound && ev.messageId == 306 && confirmedPhaseRound == round
                        && ("self".equals(phase) || "assist".equals(phase) || "boss".equals(phase)
                            || "settle".equals(phase) || "end".equals(phase))) continue;
                Map<String, BondStatus> merged = new LinkedHashMap<>();
                if (sameRound && "board_position".equals(ev.kind)) {
                    Map<Integer, Integer> board = ev.positions.getOrDefault(s, Collections.emptyMap());
                    boolean packed = StrongholdWireDecoder.hasPackedBoardPositions(board);
                    if (board.values().stream().anyMatch(p -> StrongholdWireDecoder.isDeployedPosition(p, packed))) {
                        if (wireBonds.isEmpty()) continue;
                        // 328 only reports changed IDs, including explicit removals.
                        for (BondStatus b : activeBondsBySeat.get(s)) merged.put(b.bondId, b);
                    }
                }
                for (StrongholdWireDecoder.WireBond wb : wireBonds) {
                    if (wb == null) continue;
                    String cn = StrongholdEnemyCatalog.covenantName(wb.bondId);
                    if (cn == null || cn.isEmpty()) continue;
                    int displayCount = wb.stacks > 0 ? wb.stacks : wb.opCount;
                    if (displayCount <= 0 && !wb.active) {
                        merged.remove(wb.bondId);
                        continue;
                    }
                    // 后到更正须整条替换，人数、层数和激活态不能分别取最大值。
                    merged.put(wb.bondId, new BondStatus(wb.bondId, cn, displayCount, wb.opCount,
                        wb.baseStacks, wb.tempStacks, wb.stacks, StrongholdEnemyCatalog.covenantThreshold(cn), wb.active));
                }
                List<BondStatus> list = new ArrayList<>(merged.values());
                Collections.sort(list, BOND_ORDER);
                bondRoundBySeat[s] = round;
                List<BondStatus> prevList = activeBondsBySeat.put(s, list);
                if (!sameRound || !bondListsEqual(prevList, list)) changed = true;
                continue;
            }
            // A shop-only delta is not an authoritative empty board. Do not replace
            // confirmed stacks and extra covenants with inventory-derived counts.
            int incomingRound = ev.round > 0 ? ev.round : currentRound;
            if (bondRoundBySeat[s] > 0 && bondRoundBySeat[s] >= incomingRound) continue;
            boolean hasStructured = ev.deployedPiecesBySeat.containsKey(s) || ev.benchPiecesBySeat.containsKey(s);
            List<StrongholdWireDecoder.SeatPiece> deployedPieces = ev.deployedPiecesBySeat.get(s);
            List<StrongholdWireDecoder.SeatPiece> benchPieces = ev.benchPiecesBySeat.get(s);
            List<Integer> legacyDeployed = ev.deployedChessBySeat.get(s);
            List<Integer> legacyEquips = ev.equipIdentsBySeat.get(s);
            if (!hasStructured && legacyDeployed == null && legacyEquips == null) continue;

            Map<String, List<String>> squadMap = squadBondsBySeat.get(s);
            Map<String, Set<String>> unitCovenantsByKey = new LinkedHashMap<>();

            if (hasStructured) {
                if (deployedPieces != null) {
                    for (StrongholdWireDecoder.SeatPiece piece : deployedPieces) {
                        if (piece == null) continue;
                        String charId = StrongholdEnemyCatalog.charIdForIdent(piece.chessIdent);
                        String chessId = StrongholdEnemyCatalog.chessIdForIdent(piece.chessIdent);
                        String dedupKey = resolveUnitDedupKey(piece.chessIdent, charId, chessId);
                        Set<String> set = unitCovenantsByKey.get(dedupKey);
                        if (set == null) {
                            set = new HashSet<>();
                            unitCovenantsByKey.put(dedupKey, set);
                        }
                        set.addAll(resolveUnitNativeCovenants(piece.chessIdent, squadMap, chessId, charId));
                        if (piece.attachedEquipIdents != null) {
                            for (Integer eqIdent : piece.attachedEquipIdents) {
                                if (eqIdent == null) continue;
                                String giveBond = StrongholdEnemyCatalog.equipGiveBond(eqIdent);
                                if (!giveBond.isEmpty()) {
                                    String cn = StrongholdEnemyCatalog.covenantName(giveBond);
                                    if (cn != null) set.add(cn);
                                }
                            }
                        }
                    }
                }
                if (benchPieces != null) {
                    for (StrongholdWireDecoder.SeatPiece piece : benchPieces) {
                        if (piece == null) continue;
                        String charId = StrongholdEnemyCatalog.charIdForIdent(piece.chessIdent);
                        String chessId = StrongholdEnemyCatalog.chessIdForIdent(piece.chessIdent);
                        List<String> benchCovs = new ArrayList<>();
                        for (String cn : resolveUnitNativeCovenants(piece.chessIdent, squadMap, chessId, charId)) {
                            if (StrongholdEnemyCatalog.isBenchActivatableCovenant(cn)) benchCovs.add(cn);
                        }
                        if (piece.attachedEquipIdents != null) {
                            for (Integer eqIdent : piece.attachedEquipIdents) {
                                if (eqIdent == null) continue;
                                String giveBond = StrongholdEnemyCatalog.equipGiveBond(eqIdent);
                                if (!giveBond.isEmpty()) {
                                    String cn = StrongholdEnemyCatalog.covenantName(giveBond);
                                    if (StrongholdEnemyCatalog.isBenchActivatableCovenant(cn)) benchCovs.add(cn);
                                }
                            }
                        }
                        if (!benchCovs.isEmpty()) {
                            String dedupKey = resolveUnitDedupKey(piece.chessIdent, charId, chessId);
                            Set<String> set = unitCovenantsByKey.get(dedupKey);
                            if (set == null) {
                                set = new HashSet<>();
                                unitCovenantsByKey.put(dedupKey, set);
                            }
                            set.addAll(benchCovs);
                        }
                    }
                }
            } else if (legacyDeployed != null) {
                for (Integer ident : legacyDeployed) {
                    if (ident == null) continue;
                    String charId = StrongholdEnemyCatalog.charIdForIdent(ident);
                    String chessId = StrongholdEnemyCatalog.chessIdForIdent(ident);
                    String dedupKey = resolveUnitDedupKey(ident, charId, chessId);
                    Set<String> set = unitCovenantsByKey.get(dedupKey);
                    if (set == null) {
                        set = new HashSet<>();
                        unitCovenantsByKey.put(dedupKey, set);
                    }
                    set.addAll(resolveUnitNativeCovenants(ident, squadMap, chessId, charId));
                }
            }

            Map<String, Integer> counts = new LinkedHashMap<>();
            for (Set<String> covSet : unitCovenantsByKey.values()) {
                for (String cn : covSet) {
                    Integer prev = counts.get(cn);
                    counts.put(cn, prev == null ? 1 : prev + 1);
                }
            }
            if (!hasStructured && legacyEquips != null) {
                for (Integer eqIdent : legacyEquips) {
                    if (eqIdent == null) continue;
                    String giveBond = StrongholdEnemyCatalog.equipGiveBond(eqIdent);
                    if (!giveBond.isEmpty()) {
                        String cn = StrongholdEnemyCatalog.covenantName(giveBond);
                        if (cn != null) {
                            Integer prev = counts.get(cn);
                            counts.put(cn, prev == null ? 1 : prev + 1);
                        }
                    }
                }
            }

            // 【调和】激活时使在场已有 >=1 人的 10 项核心盟约人数 +1
            Integer maniCount = counts.get("调和");
            if (maniCount != null && maniCount >= 1) {
                for (String core : StrongholdEnemyCatalog.CORE_COVENANTS) {
                    Integer cur = counts.get(core);
                    if (cur != null && cur >= 1) {
                        counts.put(core, cur + 1);
                    }
                }
            }

            List<BondStatus> list = new ArrayList<>();
            for (Map.Entry<String, Integer> entry : counts.entrySet()) {
                int c = entry.getValue();
                if (c <= 0) continue;
                int th = StrongholdEnemyCatalog.covenantThreshold(entry.getKey());
                list.add(new BondStatus(entry.getKey(), c, th));
            }
            Collections.sort(list, BOND_ORDER);
            bondRoundBySeat[s] = 0; // 人数推算没有可信的永久/临时层数基线。
            List<BondStatus> prevList = activeBondsBySeat.put(s, list);
            if (!bondListsEqual(prevList, list)) changed = true;
        }
        return changed;
    }

    private static boolean updateRuntimeMaps(StrongholdWireDecoder.Event ev, long now) {
        boolean changed = updateShopLevels(ev);
        for (Map.Entry<Integer, Integer> entry : ev.streakBySeat.entrySet()) {
            if (!entry.getValue().equals(streakBySeat.put(entry.getKey(), entry.getValue()))) changed = true;
        }
        for (Map.Entry<Integer, Integer> e : ev.hpBySeat.entrySet()) {
            if (e.getKey() >= 1 && e.getKey() <= 4 && e.getValue() != null) {
                Integer prevHp = hpBySeat.put(e.getKey(), e.getValue());
                if (!e.getValue().equals(prevHp)) changed = true;
            }
        }
        boolean anyDmg = false;
        for (Map.Entry<Integer, Integer> e : ev.bossDamageBySeat.entrySet()) {
            int s = e.getKey();
            int dmg = e.getValue() != null ? e.getValue() : 0;
            if (s >= 1 && s <= 4 && dmg > 0) {
                Integer prev = bossDamageBySeat.get(s);
                if (prev == null || dmg > prev) {
                    bossDamageBySeat.put(s, dmg);
                    changed = true;
                }
                anyDmg = true;
            }
        }
        // 结算累计没有新的战斗步，不启动计时，也不覆盖断档前的采样。
        if (anyDmg && !"settle".equals(phase) && !"end".equals(phase)) {
            long prevSec = bossStartMs > 0 ? (bossLastMs - bossStartMs) / 1000L : -1L;
            if (bossStartMs == 0) {
                bossStartMs = now;
                changed = true;
            }
            if (bossCombatStartMs == 0) {
                bossCombatStartMs = now;
                changed = true;
            }
            bossLastMs = now;
            if (bossRoundNumber > 0 && currentRound == bossRoundNumber) bossFrames.noteProgress(now, false, 0);
            long curSec = (bossLastMs - bossStartMs) / 1000L;
            if (curSec != prevSec) changed = true;
        }
        return changed;
    }

    private static void mergeSpawns(List<StrongholdWireDecoder.SpawnPreview> previews) {
        if (previews == null || previews.isEmpty()) return;
        Map<Integer, Map<String, Integer>> batchByRound = new LinkedHashMap<>();
        for (StrongholdWireDecoder.SpawnPreview sp : previews) {
            // 负索引是赏金等额外刷怪。按行动过滤后再合并，保留同 ID 的正常波次。
            if (sp.actionIndex < 0 || sp.roundNumber < 1 || sp.roundNumber > 15 || sp.count <= 0) continue;
            Map<String, Integer> map = batchByRound.get(sp.roundNumber);
            if (map == null) {
                map = new LinkedHashMap<>();
                batchByRound.put(sp.roundNumber, map);
            }
            map.put(sp.actionIndex + "|" + sp.enemyId, sp.count);
        }
        for (Map.Entry<Integer, Map<String, Integer>> entry : batchByRound.entrySet()) {
            LinkedHashMap<String, Integer> agg = new LinkedHashMap<>();
            for (Map.Entry<String, Integer> item : entry.getValue().entrySet()) {
                int bar = item.getKey().indexOf('|');
                String eid = bar >= 0 ? item.getKey().substring(bar + 1) : item.getKey();
                Integer prev = agg.get(eid);
                agg.put(eid, (prev == null ? 0 : prev) + item.getValue());
            }
            spawnPlanByRound.put(entry.getKey(), agg);
        }
    }

    private static String resolveEnemyId(String explicitId, int instanceId, boolean isToken) {
        if (explicitId != null && !explicitId.isEmpty()) return explicitId;
        if (isToken) {
            String tok = StrongholdEnemyCatalog.resolveTokenEnemyId(instanceId);
            if (!tok.isEmpty()) return tok;
        }
        return "";
    }

    static synchronized int pickForecastRound() {
        int next = currentRound > 0 ? Math.min(15, currentRound + 1) : 1;
        if ("prep".equals(phase) || "special_prep".equals(phase)) {
            if (spawnPlanByRound.containsKey(currentRound)) return currentRound;
            if (spawnPlanByRound.containsKey(next)) return next;
        } else {
            if (spawnPlanByRound.containsKey(next)) return next;
            if (spawnPlanByRound.containsKey(currentRound)) return currentRound;
        }
        int best = 0;
        for (Integer r : spawnPlanByRound.keySet()) {
            if (r >= currentRound && (best == 0 || r < best)) best = r;
        }
        return best;
    }

    static synchronized List<EnemyCount> getSpawnList(int roundNo) {
        LinkedHashMap<String, Integer> map = spawnPlanByRound.get(roundNo);
        if (map == null || map.isEmpty()) return Collections.emptyList();
        List<EnemyCount> list = new ArrayList<>();
        for (Map.Entry<String, Integer> e : map.entrySet()) {
            list.add(new EnemyCount(e.getKey(), StrongholdEnemyCatalog.enemyName(e.getKey()), e.getValue()));
        }
        Collections.sort(list, (a, b) -> Integer.compare(b.count, a.count));
        return list;
    }

    static synchronized String formatSpawnSummary(int roundNo, int maxKinds) {
        List<EnemyCount> list = getSpawnList(roundNo);
        if (list.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < Math.min(maxKinds, list.size()); i++) {
            if (i > 0) sb.append(" · ");
            sb.append(list.get(i).name).append("×").append(list.get(i).count);
        }
        if (list.size() > maxKinds) sb.append(" 等").append(list.size()).append("种");
        return sb.toString();
    }

    static synchronized List<RoundWave> buildNextTwoWaves() {
        List<RoundWave> all = buildAllWaves();
        if (all.isEmpty()) return Collections.emptyList();
        int anchor = pickForecastRound();
        if (anchor <= 0) anchor = Math.max(1, currentRound);
        List<RoundWave> nextTwo = new ArrayList<>(2);
        for (RoundWave w : all) {
            if (w.round >= anchor) {
                nextTwo.add(w);
                if (nextTwo.size() >= 2) break;
            }
        }
        if (nextTwo.isEmpty() && !all.isEmpty()) {
            int start = Math.max(0, all.size() - 2);
            for (int i = start; i < all.size(); i++) nextTwo.add(all.get(i));
        }
        return nextTwo;
    }

    static synchronized List<BondStatus> getSeatBonds(int seat) {
        List<BondStatus> list = activeBondsBySeat.get(seat);
        return list != null ? new ArrayList<>(list) : Collections.<BondStatus>emptyList();
    }

    static synchronized List<BondStatus> getLiveSeatBonds(int seat) {
        List<BondStatus> rows = getSeatBonds(seat);
        if (!rows.isEmpty() && bondRoundBySeat[seat] > 0 && bondRoundBySeat[seat] < currentRound) {
            // Other seats can advance first. Expire temporary stacks in the live
            // view without changing the previous round's frozen report.
            for (int i = 0; i < rows.size(); i++) {
                BondStatus b = rows.get(i);
                if (b.tempStacks > 0) rows.set(i, b.withStacks(b.baseStacks, 0));
            }
            Collections.sort(rows, BOND_ORDER);
        }
        return rows;
    }

    private static String currentMatchKey() {
        if (matchSerial <= 0) return "";
        if (careerMatchKey.isEmpty()) careerMatchKey = "mobile:" + java.util.UUID.randomUUID();
        return careerMatchKey;
    }

    static synchronized List<RoundWave> buildAllWaves() {
        if (spawnPlanByRound.isEmpty()) return Collections.emptyList();
        List<Integer> rounds = new ArrayList<>(spawnPlanByRound.keySet());
        Collections.sort(rounds);
        List<RoundWave> waves = new ArrayList<>();
        for (Integer r : rounds) {
            List<EnemyCount> list = getSpawnList(r);
            if (!list.isEmpty()) waves.add(new RoundWave(currentMatchKey(), r, list));
        }
        return waves;
    }

    private static String seatLabel(int seat) {
        String n = playerNames.get(seat);
        if (n != null && !n.isEmpty()) {
            return n;
        }
        return seat + "P";
    }

    private static boolean isHiddenBossActive() {
        return bossRoundNumber >= 15 || (bossRoundNumber == 0 && currentRound >= 15);
    }

    private static String resolveActiveBossIdRaw(boolean hidden) {
        String planId = bossPlanIdByHidden.get(hidden);
        if (planId != null && !planId.isEmpty()) return planId;
        if (hidden && hiddenBossIdRaw != null && !hiddenBossIdRaw.isEmpty()) return hiddenBossIdRaw;
        return bossIdRaw != null ? bossIdRaw : "";
    }

    private static int seatHp(int seat) {
        Integer h = hpBySeat.get(seat);
        return h != null ? h : -1;
    }

    private static int seatShopLevel(int seat) {
        Integer lv = shopLevelBySeat.get(seat);
        return lv != null ? lv : 0;
    }

    /** 构造指定单回合（round > 0）或整局累计（round == 0）的 4 玩家漏/兜图表快照。 */
    static synchronized LeakSnapshot buildLeakSnapshot(int targetRound) {
        int[] leaked = new int[5];
        int[] assisted = new int[5];
        int[] covered = new int[5];
        int[] escaped = new int[5];
        boolean[] leakKnown = new boolean[5], assistKnown = new boolean[5], escapeKnown = new boolean[5];
        LinkedHashMap<String, Integer> enemyCounts = new LinkedHashMap<>();

        for (Map.Entry<Integer, RoundLeakRecord> entry : leaksByRound.entrySet()) {
            if (targetRound > 0 && entry.getKey() != targetRound) continue;
            RoundLeakRecord rec = entry.getValue();
            boolean skipped = rec.helpSkipped && !rec.hasHelpEvidence();
            for (int s = 1; s <= 4; s++) {
                if (entry.getKey() > eliminatedAt.getOrDefault(s, 15)) continue;
                int count = rec.leaksFor(s, skipped);
                // 协防尚未结算时，不能将仍在场的敌人判为净漏。先按回合约束，再累计。
                int net = skipped ? count : Math.min(count, rec.escapedBySeat[s]);
                // 一席的本路结算不能证明其他席也已结算。空记录（如只有击杀）不代表零漏。
                boolean known = count > 0 || rec.hasEscapedReported || (s == selfSeat && rec.selfLeaksRaw >= 0);
                leakKnown[s] |= known;
                assistKnown[s] |= rec.assistedBySeat[s] > 0 || rec.helpSettled || skipped;
                escapeKnown[s] |= net > 0 || rec.helpSettled || (known && (skipped || count == 0));
                leaked[s] += count;
                assisted[s] += rec.assistedBySeat[s];
                escaped[s] += net;
                covered[s] += Math.min(count - net, rec.coveredForSeat[s]);
            }
            for (Map.Entry<String, String> enemy : rec.escapeEnemyIds.entrySet()) {
                String key = enemy.getKey();
                HelpKillRecord kill = rec.helpKillRecords.get(key);
                int owner = rec.escapeOwners.getOrDefault(key, kill == null ? 0 : kill.ownerUid);
                // 只用同回合、同实例（含衍生标记）补齐本机怪种，不从名单差集推算数量。
                if (selfSeat > 0 && owner == selfSeat && rec.selfLeaksRaw >= 0 && !rec.selfLeakKeys.contains(key)) continue;
                String id = enemy.getValue();
                enemyCounts.put(id, enemyCounts.getOrDefault(id, 0) + 1);
            }
        }

        int sumLeak = 0, sumAssist = 0, sumEsc = 0;
        List<SeatLeakRow> rows = new ArrayList<>();
        int effectiveSelf = selfSeat >= 1 && selfSeat <= 4 ? selfSeat : 0;
        for (int s = 1; s <= 4; s++) {
            sumLeak += leaked[s];
            sumAssist += assisted[s];
            sumEsc += escaped[s];
            String stratShort = shortStrategistName(resolveStrategistName(skillIdBySeat.getOrDefault(s, "")));
            int[] unitCounts = countSeatBoardUnits(s);
            List<BondStatus> bonds = getLiveSeatBonds(s);
            boolean pending = !bonds.isEmpty() && bondRoundBySeat[s] > 0 && bondRoundBySeat[s] < currentRound;
            rows.add(new SeatLeakRow(s, seatLabel(s), s == effectiveSelf, seatHp(s), seatShopLevel(s), leaked[s], assisted[s], covered[s], escaped[s], bonds, stratShort,
                unitCounts[0], unitCounts[1], leakKnown[s], assistKnown[s], escapeKnown[s], pending));
        }
        List<EnemyCount> enemies = new ArrayList<>();
        for (Map.Entry<String, Integer> e : enemyCounts.entrySet()) {
            enemies.add(new EnemyCount(e.getKey(), StrongholdEnemyCatalog.enemyName(e.getKey()), e.getValue()));
        }
        Collections.sort(enemies, (a, b) -> Integer.compare(b.count, a.count));
        return new LeakSnapshot(targetRound, sumLeak, sumAssist, sumEsc, rows, enemies);
    }

    static String shortStrategistName(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        if ("盟约·辅助干员".equals(trimmed)) return "Pith";
        String unquoted = trimmed.replaceAll("^[“”\"'「」『』]+", "");
        if (unquoted.startsWith("伊奥莱塔·罗素") || unquoted.startsWith("伊奥莱塔・罗素")) {
            return "伊奥莱塔·罗素";
        }
        int dot = -1;
        for (int i = 0; i < unquoted.length(); i++) {
            char c = unquoted.charAt(i);
            if (c == '·' || c == '・') { dot = i; break; }
        }
        String head = dot > 0 ? unquoted.substring(0, dot) : unquoted;
        String base = head.replaceAll("[“”\"'「」『』]+$", "").trim();
        if (base.isEmpty()) base = trimmed.replaceAll("[“”\"'「」『』]+", "").trim();
        if ("mechanist".equalsIgnoreCase(base)) return "Mech";
        if ("stormeye".equalsIgnoreCase(base)) return "Storm";
        return base;
    }

    private static int[] countSeatBoardUnits(int seat) {
        Map<Integer, Integer> seatPieces = pieceIds.get(seat);
        if (seatPieces == null || seatPieces.isEmpty()) return new int[] { 0, 0 };
        Map<Integer, Integer> board = positions.getOrDefault(seat, Collections.<Integer, Integer>emptyMap());
        boolean hasPacked = StrongholdWireDecoder.hasPackedBoardPositions(board);
        int deployed = 0, golden = 0;
        for (Map.Entry<Integer, Integer> piece : seatPieces.entrySet()) {
            Integer posObj = board.get(piece.getKey());
            if (!StrongholdWireDecoder.isDeployedPosition(posObj, hasPacked)) continue;
            deployed++;
            String[] meta = resolvePieceMeta(seat, piece.getValue());
            if ("1".equals(meta[4])) golden++;
        }
        return new int[] { deployed, golden };
    }

    static synchronized BossSnapshot buildBossSnapshot() {
        String resolvedId = EnemyPortraitAtlas.resolveBossEnemyId(resolveActiveBossIdRaw(isHiddenBossActive()));
        String bName = !resolvedId.isEmpty() ? StrongholdEnemyCatalog.enemyName(resolvedId) : "终局首领";
        int teamDmg = 0;
        List<int[]> rawSeats = new ArrayList<>();
        boolean[] lowerBoundBySeat = new boolean[5];
        Map<Integer, Integer> official = new HashMap<>();
        for (int i = 0; i < bossFrames.official.size(); i += 3)
            official.merge(bossFrames.official.get(i), bossFrames.official.get(i + 2), Integer::sum);
        for (int s = 1; s <= 4; s++) {
            int pct = bossMilestonePctBySeat.getOrDefault(s, 0);
            int floor = (int)Math.round((long)bossMaxHp * pct / 100.0);
            int officialSum = official.getOrDefault(s, 0), uplink = bossFrames.uplink.getOrDefault(s, 0);
            int observed = Math.max(officialSum, uplink);
            Integer server = bossDamageBySeat.get(s);
            boolean useServer = server != null && (server > 0 || (observed <= 0 && floor <= 0));
            boolean useMilestone = !useServer && floor > observed;
            int damage = useServer ? server : useMilestone ? floor : observed;
            // 同伤害时上行优先；只有实际采用里程碑或官方榜才是下界。
            lowerBoundBySeat[s] = useMilestone || (!useServer && officialSum > uplink);
            teamDmg = (int)Math.min(Integer.MAX_VALUE, (long)teamDmg + damage);
            rawSeats.add(new int[] {s, damage, useMilestone || (bossMaxHp <= 0 && damage == 0) ? pct : 0});
        }
        double stepDur = bossFrames.combatDurationSec();
        int elapsedSec;
        if (stepDur == 0.0) {
            elapsedSec = 0;
        } else if (stepDur > 0.0) {
            elapsedSec = Math.max(1, (int) Math.round(stepDur));
        } else if (bossCombatStartMs > 0) {
            long endMs = bossCombatEndMs > 0 ? bossCombatEndMs : bossLastMs;
            long elapsedMs = endMs >= bossCombatStartMs ? (endMs - bossCombatStartMs) : 0L;
            elapsedSec = elapsedMs > 0 ? Math.max(1, (int) Math.round(elapsedMs / 1000.0)) : 0;
        } else {
            elapsedSec = 0;
        }
        int attributed = teamDmg;
        if (bossFrames.liveHp != null && bossMaxHp > 0) {
            int dealt = bossMaxHp - bossFrames.liveHp;
            teamDmg = "settle".equals(phase) || "end".equals(phase) ? Math.max(dealt, attributed) : dealt;
        }
        if (bossDefeated && bossMaxHp > 0) teamDmg = Math.max(teamDmg, bossMaxHp);
        int teamDps = teamDmg > 0 && elapsedSec > 0 ? Math.round((float) teamDmg / elapsedSec) : 0;

        int effMaxHp = bossMaxHp;
        int effectiveBossHp = bossDefeated ? 0 : bossFrames.liveHp != null ? bossFrames.liveHp : bossHp;
        if (effMaxHp > 0 && teamDmg > 0)
            effectiveBossHp = Math.min(effectiveBossHp, Math.max(0, effMaxHp - teamDmg));
        int hpPct = bossDefeated ? 0 : (effMaxHp > 0 && effectiveBossHp >= 0)
            ? Math.max(0, Math.min(100, Math.round(effectiveBossHp * 100f / effMaxHp))) : -1;

        int effectiveSelf = selfSeat >= 1 && selfSeat <= 4 ? selfSeat : 0;
        Collections.sort(rawSeats, (a, b) -> {
            int c = Integer.compare(b[1], a[1]);
            return c != 0 ? c : Integer.compare(a[0], b[0]);
        });
        List<BossPlayerRow> players = new ArrayList<>();
        for (int i = 0; i < rawSeats.size(); i++) {
            int s = rawSeats.get(i)[0];
            int d = rawSeats.get(i)[1];
            int dps = d > 0 && elapsedSec > 0 ? Math.round((float) d / elapsedSec) : 0;
            int bossHpPct = effMaxHp > 0 ? (int)Math.min(100, Math.max(0, Math.floor(((float)d / (float)effMaxHp) * 100.0f))) : 0;
            bossHpPct = Math.max(bossHpPct, rawSeats.get(i)[2]);
            int share = effMaxHp > 0 ? bossHpPct : attributed > 0 ? (int)((long)d * 100 / attributed) : 0;
            players.add(new BossPlayerRow(i + 1, s, seatLabel(s), s == effectiveSelf, d, dps, bossHpPct, share, lowerBoundBySeat[s]));
        }
        return new BossSnapshot(resolvedId, bName, effectiveBossHp, effMaxHp, hpPct, teamDmg, teamDps, elapsedSec, players);
    }

    static synchronized String formatLeakSummary() {
        int r = currentRound > 0 ? currentRound : 1;
        LeakSnapshot snap = buildLeakSnapshot(r);
        if (snap.totalLeaks == 0 && snap.totalAssisted == 0 && snap.totalEscaped == 0) return "";
        StringBuilder sb = new StringBuilder();
        sb.append("总漏 ").append(snap.totalLeaks).append(" · 兜 ").append(snap.totalAssisted);
        if (snap.totalEscaped > 0) sb.append(" · 逃 ").append(snap.totalEscaped);
        return sb.toString();
    }

    private static OverlayFrame overlayFrame() {
        return new OverlayFrame(running, currentRound, phase, selfSeat, seatHp(selfSeat), modeId, selfShopGoods,
            eventLogs.isEmpty() ? null : eventLogs.get(eventLogs.size() - 1), stateVersion, matchSerial, overlayPresence, selfBoardVersion);
    }

    static synchronized TelemetrySnapshot buildTelemetrySnapshot() {
        int fcRound = pickForecastRound();
        List<EnemyCount> fcList = fcRound > 0 ? getSpawnList(fcRound) : Collections.<EnemyCount>emptyList();
        List<RoundWave> nextTwo = buildNextTwoWaves();
        List<RoundWave> allWaves = buildAllWaves();
        int curR = currentRound > 0 ? currentRound : 1;
        LeakSnapshot curLeak = buildLeakSnapshot(curR);
        LeakSnapshot cumLeak = buildLeakSnapshot(0);
        boolean activeHasLeaks = curLeak.totalLeaks > 0 || curLeak.totalEscaped > 0 || "assist".equals(phase);
        Map<String, Integer> owned = new HashMap<>();
        Set<String> golden = new HashSet<>();
        for (int ident : pieceIds.getOrDefault(selfSeat, Collections.emptyMap()).values()) {
            String[] meta = resolvePieceMeta(selfSeat, ident, true);
            String name = StrongholdEnemyCatalog.normalizeOperatorName(meta[2]);
            if (name.isEmpty()) continue;
            if ("1".equals(meta[4])) golden.add(name);
            else owned.put(name, owned.getOrDefault(name, 0) + 1);
        }
        return new TelemetrySnapshot(
            overlayFrame(), bansConfirmed ? bannedCovenants.size() : -1,
            fcRound, fcList, nextTwo, allWaves, activeHasLeaks, cumLeak, curLeak, buildBossSnapshot(),
            getRecentLogs(12), owned, golden, bannedCovenants
        );
    }

    static synchronized void noteGameConnectionClosing() {
        ledger.interrupt();
        bossFrames.timeline.interrupt();
        if (!overlayFrame().inMatch()) return;
        overlayPresence = OverlayPresence.SUSPECT;
        stateVersion++;
        pushToOverlay();
    }

    static synchronized void noteGameConnectionClosed() {
        ledger.interrupt();
        bossFrames.timeline.interrupt();
        ambiguousSpawnPreviews = null;
        if (currentRound <= 0 || "idle".equals(phase) || "end".equals(phase)) return;
        phase = "end";
        pendingTeam = null;
        overlayPresence = OverlayPresence.NORMAL;
        selfShopGoods = Collections.emptyList();
        stateVersion++;
        pushToOverlay();
    }

    private static boolean sameShelf(List<ShopGoodSnapshot> a, List<ShopGoodSnapshot> b) {
        if (a == b) return true;
        if (a.size() != b.size()) return false;
        for (int i = 0; i < a.size(); i++) {
            ShopGoodSnapshot x = a.get(i), y = b.get(i);
            if (x.slot != y.slot || x.identifier != y.identifier || x.purchased != y.purchased || x.price != y.price
                    || x.isEquip != y.isEquip || !java.util.Objects.equals(x.name, y.name)
                    || x.unavailable != y.unavailable || !x.covenants.equals(y.covenants)) return false;
        }
        return true;
    }

    static synchronized void onCatalogReloaded() {
        if (!running) return;
        refreshShopGoods();
        stateVersion++;
        pushToOverlay();
    }

    private static void pushToOverlay() { pushToOverlay(true); }

    private static void pushToOverlay(boolean urgent) {
        LanHostServer.onCaptureUpdated();
        try {
            OverlayService.updateTelemetrySnapshot(overlayFrame(), urgent);
        } catch (Throwable ignored) {}
    }

    private static JSONObject seatValues(Map<Integer, Integer> values) throws org.json.JSONException {
        JSONObject obj = new JSONObject();
        for (Map.Entry<Integer, Integer> e : values.entrySet()) obj.put(String.valueOf(e.getKey()), e.getValue());
        return obj;
    }

    private static Integer bossInstanceIdent(BossHitKey hit) {
        // R15 备战也会替换当前棋盘，归档 R14 时不能借用后续回合的实例。
        for (int r = bossRoundNumber; r >= 1; r--) {
            Map<Integer, SeatBoardSnapshot> seats = roundLineupSnapshots.get(r);
            SeatBoardSnapshot board = seats == null ? null : seats.get(hit.player);
            if (board == null) continue;
            Integer equip = board.equipInstToIdent.get(hit.attacker);
            if (hit.source == 2 && equip != null) return equip;
            Integer piece = board.pieces.get(hit.attacker);
            if (piece != null) return piece;
            if (equip != null) return equip;
        }
        if (currentRound != bossRoundNumber) return null;
        Integer equip = equipInstToIdentBySeat.getOrDefault(hit.player, Collections.emptyMap()).get(hit.attacker);
        if (hit.source == 2 && equip != null) return equip;
        Integer piece = pieceHistoryBySeat.getOrDefault(hit.player, Collections.emptyMap()).get(hit.attacker);
        return piece != null ? piece : equip;
    }

    private static void addBossOperator(JSONObject row, int player, int id, BossHitKey hit) throws org.json.JSONException {
        if (player < 1 || player > 4 || (hit != null && (hit.source < 0 || hit.source > 3))) return;
        if (id < 0) {
            row.put("char_id", "__env__").put("operator_name", "非单卡/同步伤害");
            return;
        }
        // 官方榜直接给 identifier；341 的 attacker 必须先查实例，只有来源 2 可直接给陷阱编号。
        Integer mapped = hit == null ? null : bossInstanceIdent(hit);
        int ident = mapped != null ? mapped : id;
        String trap = StrongholdEnemyCatalog.trapIdForIdent(ident);
        String charId, name;
        if (!trap.isEmpty()) {
            if (hit != null && mapped == null && hit.source != 2) return;
            charId = trap;
            name = StrongholdEnemyCatalog.nameForIdent(ident);
        } else if (!StrongholdEnemyCatalog.chessIdForIdent(ident).isEmpty()
                || !StrongholdEnemyCatalog.charIdForIdent(ident).isEmpty()) {
            if (hit != null && mapped == null) return;
            String[] meta = resolvePieceMeta(player, ident);
            charId = meta[1];
            name = meta[2];
        } else {
            if (ident <= 0) return;
            List<StrongholdWireDecoder.SquadSlot> squad = squadSlotsBySeat.getOrDefault(player, Collections.emptyList());
            charId = StrongholdEnemyCatalog.numericOperatorId(ident, squad, mapped != null);
            name = StrongholdEnemyCatalog.operatorName(charId);
        }
        if (!charId.isEmpty() && !name.isEmpty()) row.put("char_id", charId).put("operator_name", name);
    }

    private static JSONObject bossReport() {
        try {
            JSONObject row = new JSONObject(), coverage = new JSONObject();
            boolean hidden = bossRoundNumber == 15;
            Map<Integer, List<Integer>> groups = bossGroups.get(hidden);
            Set<Integer> uplinkSeats = bossFrames.uplink.keySet();
            List<Integer> steps = new ArrayList<>(bossFrames.observedStepSeqs);
            Collections.sort(steps);
            double continuity = 0;
            if (!steps.isEmpty() && bossFrames.maxStepSeq > 0) {
                int last = Math.max(bossFrames.maxStepSeq, steps.get(steps.size() - 1));
                int prefix = steps.get(0) > 30 ? steps.get(0) - 1 : 0;
                int gaps = 0;
                for (int i = 1; i < steps.size(); i++) {
                    int delta = steps.get(i) - steps.get(i - 1);
                    if (delta > 30) gaps += delta - 1;
                }
                continuity = Math.max(0.0, (last - Math.max(prefix, gaps)) / (double)last);
            }
            JSONArray official = new JSONArray();
            for (int i = 0; i < bossFrames.official.size(); i += 3) {
                int player = bossFrames.official.get(i), ident = bossFrames.official.get(i + 1);
                JSONObject entry = new JSONObject().put("player", player)
                    .put("identifier", ident).put("damage", bossFrames.official.get(i + 2));
                addBossOperator(entry, player, ident, null);
                official.put(entry);
            }
            JSONArray uplinkRows = new JSONArray();
            for (Map.Entry<BossHitKey, Long> e : bossFrames.hits.entrySet()) {
                BossHitKey hit = e.getKey();
                JSONObject entry = new JSONObject().put("player", hit.player).put("attacker", hit.attacker)
                    .put("source", hit.source).put("damage", e.getValue());
                addBossOperator(entry, hit.player, hit.attacker, hit);
                uplinkRows.put(entry);
            }
            bossFrames.putTimeline(row);
            for (Map.Entry<Integer, Set<Integer>> e : bossFrames.acks.entrySet()) {
                if (e.getValue().isEmpty()) continue;
                int matched = 0;
                for (int seq : e.getValue()) if (bossFrames.uplinkSeqs.contains(seq)) matched++;
                List<Integer> seats = groups == null ? null : groups.get(e.getKey());
                boolean local;
                if (seats == null || seats.isEmpty()) local = bossFrames.acks.size() == 1 && !uplinkSeats.isEmpty();
                else if (selfSeat >= 1 && selfSeat <= 4) local = seats.contains(selfSeat);
                else local = !uplinkSeats.isEmpty() && seats.containsAll(uplinkSeats);
                coverage.put(String.valueOf(e.getKey()), local ? Math.round(matched * continuity * 10000 / e.getValue().size()) / 10000.0 : 0.0);
            }
            if (groups != null) {
                JSONArray sizes = new JSONArray();
                for (Map.Entry<Integer, List<Integer>> e : groups.entrySet())
                    sizes.put(new JSONObject().put("group", e.getKey()).put("players", e.getValue().size()).put("seats", new JSONArray(e.getValue())));
                String planId = resolveActiveBossIdRaw(hidden);
                JSONObject planObj = new JSONObject().put("hidden", hidden).put("group_sizes", sizes);
                if (!planId.isEmpty()) planObj.put("id", planId);
                row.put("boss_plan", planObj);
            }
            Integer live = bossDefeated ? Integer.valueOf(0) : bossFrames.liveHp;
            double reportDur = bossFrames.combatDurationSec();
            Object bossDurationVal = reportDur > 0.0
                ? Double.valueOf(reportDur)
                : (reportDur == 0.0
                    ? JSONObject.NULL
                    : (buildBossSnapshot().elapsedSec > 0 ? Integer.valueOf(buildBossSnapshot().elapsedSec) : JSONObject.NULL));
            return row.put("boss_hp", bossMaxHp > 0 ? bossMaxHp : JSONObject.NULL)
                .put("boss_live_hp", live == null ? JSONObject.NULL : live)
                .put("boss_dealt_hp", live != null && bossMaxHp > 0 ? Math.max(0, bossMaxHp - live) : JSONObject.NULL)
                .put("boss_countdown_sec", bossFrames.countdown == null ? JSONObject.NULL : bossFrames.countdown)
                .put("boss_cleared_enemies", bossFrames.cleared == null ? JSONObject.NULL : bossFrames.cleared)
                .put("boss_duration", bossDurationVal)
                .put("boss_damage", seatValues(bossDamageBySeat)).put("boss_percent", seatValues(bossMilestonePctBySeat))
                .put("boss_official", official).put("boss_uplink", seatValues(bossFrames.uplink))
                .put("boss_uplink_rows", uplinkRows)
                .put("boss_group_coverage", coverage).put("boss_ended", bossDefeated || currentRound > bossRoundNumber || "settle".equals(phase) || "end".equals(phase));
        } catch (org.json.JSONException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static JSONObject boardLineups(SelfPeakSummary peaks) throws org.json.JSONException {
        JSONObject out = new JSONObject();
        Set<Integer> seats = new java.util.TreeSet<>();
        seats.addAll(pieceIds.keySet());
        seats.addAll(squadSlotsBySeat.keySet());
        seats.addAll(equipInstToIdentBySeat.keySet());
        seats.addAll(activeBondsBySeat.keySet());
        seats.addAll(skillIdBySeat.keySet());
        for (int seatId : seats) {
            if (seatId < 1 || seatId > 4) continue;
            JSONArray field = new JSONArray(), bench = new JSONArray();
            Map<Integer, Integer> seatPieces = pieceIds.getOrDefault(seatId, Collections.<Integer, Integer>emptyMap());
            Map<Integer, Integer> board = positions.getOrDefault(seatId, Collections.<Integer, Integer>emptyMap());
            Map<Integer, int[]> metaMap = posMeta.getOrDefault(seatId, Collections.<Integer, int[]>emptyMap());
            Map<Integer, List<Integer>> pEquips = pieceEquipsBySeat.getOrDefault(seatId, Collections.<Integer, List<Integer>>emptyMap());
            boolean hasPacked = StrongholdWireDecoder.hasPackedBoardPositions(board);
            RoundLeakRecord stats = seatId == selfSeat ? leaksByRound.get(currentRound) : null;

            for (Map.Entry<Integer, Integer> piece : seatPieces.entrySet()) {
                int inst = piece.getKey(), id = piece.getValue();
                String[] meta = resolvePieceMeta(seatId, id);
                String chessId = meta[0];
                String charId = meta[1];
                String opName = meta[2];
                int tier = Integer.parseInt(meta[3]);
                boolean isGolden = "1".equals(meta[4]);
                List<Integer> eqIds = pEquips.get(inst);
                JSONObject unit = new JSONObject()
                    .put("inst_id", inst)
                    .put("identifier", id)
                    .put("chess_id", chessId)
                    .put("char_id", charId)
                    .put("name", opName)
                    .put("tier", tier)
                    .put("is_golden", isGolden)
                    .put("equip_ids", eqIds != null ? new JSONArray(eqIds) : new JSONArray());
                StrongholdWireDecoder.SquadSlot ownSlot = matchOwnSquadSlot(seatId, charId, chessId, opName);
                if (ownSlot != null) {
                    unit.put("skill_index", ownSlot.skillIndex)
                        .put("uniequip_id", ownSlot.uniequipId)
                        .put("potential", ownSlot.potential)
                        .put("tmpl_id", ownSlot.tmplId)
                        .put("cultivate_id", ownSlot.cultivateId);
                }
                Integer posObj = board.get(inst);
                if (posObj != null) unit.put("position", posObj.intValue());
                int[] pm = metaMap.get(inst);
                if (pm != null && pm.length == 2) {
                    unit.put("pos_meta", new JSONArray().put(pm[0]).put(pm[1]));
                }
                boolean deployed = StrongholdWireDecoder.isDeployedPosition(posObj, hasPacked);
                if (deployed && seatId == selfSeat) {
                    if (stats != null) {
                        int[] st = stats.charStatus.get(inst), info = stats.charInfo.get(inst);
                        if (st != null) unit.put("hp_pct", st[0]).put("sp_pct", st[1]).put("respawn_pct", st[2]);
                        if (info != null) unit.put("final_atk", info[0]).put("final_atk_speed", info[1]);
                    }
                    int[] peak = null;
                    if (!charId.isEmpty()) peak = peaks.peaksByChar.get(charId);
                    if (peak == null && !opName.isEmpty()) peak = peaks.peaksByName.get(opName);
                    if (peak == null) peak = peaks.peaksByInst.get(inst);
                    if (peak != null && peak[0] > 0) {
                        unit.put("peak_atk", peak[0])
                            .put("peak_atk_speed", peak[1])
                            .put("peak_round", peak[2]);
                    }
                }
                (deployed ? field : bench).put(unit);
            }

            JSONArray equipsArr = new JSONArray();
            Map<Integer, Integer> seatEquips = equipInstToIdentBySeat.getOrDefault(seatId, Collections.<Integer, Integer>emptyMap());
            for (Map.Entry<Integer, Integer> eq : seatEquips.entrySet()) {
                int eqInst = eq.getKey();
                int eqIdent = eq.getValue();
                String eqChessId = StrongholdEnemyCatalog.chessIdForIdent(eqIdent);
                String eqTrapId = StrongholdEnemyCatalog.trapIdForIdent(eqIdent);
                String eqItemType = StrongholdEnemyCatalog.itemTypeForIdent(eqIdent);
                String eqName = StrongholdEnemyCatalog.nameForIdent(eqIdent);
                String giveBond = StrongholdEnemyCatalog.equipGiveBond(eqIdent);
                JSONObject eqObj = new JSONObject()
                    .put("inst_id", eqInst)
                    .put("identifier", eqIdent)
                    .put("chess_id", eqChessId)
                    .put("trap_id", eqTrapId)
                    .put("name", !eqName.isEmpty() ? eqName : ("装备 #" + eqIdent))
                    .put("tier", parseTierFromChessId(eqChessId))
                    .put("is_golden", eqChessId.endsWith("_b"))
                    .put("item_type", !eqItemType.isEmpty() ? eqItemType : "EQUIP");
                if (!giveBond.isEmpty()) eqObj.put("give_bond_id", giveBond);
                Integer eqPos = board.get(eqInst);
                if (eqPos != null) eqObj.put("position", eqPos.intValue());
                equipsArr.put(eqObj);
            }

            JSONArray squadArr = new JSONArray();
            List<StrongholdWireDecoder.SquadSlot> slots = squadSlotsBySeat.get(seatId);
            if (slots != null) {
                for (StrongholdWireDecoder.SquadSlot slot : slots) {
                    String sName = resolveNameByCharId(slot.charId);
                    squadArr.put(new JSONObject()
                        .put("chess_id", slot.chessId)
                        .put("char_id", slot.charId)
                        .put("name", !sName.isEmpty() ? sName : slot.charId)
                        .put("bonds", new JSONArray(slot.bonds))
                        .put("is_banned", slot.isBanned)
                        .put("skill_index", slot.skillIndex)
                        .put("uniequip_id", slot.uniequipId)
                        .put("potential", slot.potential)
                        .put("slot_type", slot.slotType)
                        .put("tmpl_id", slot.tmplId)
                        .put("cultivate_id", slot.cultivateId));
                }
            }

            String skillId = skillIdBySeat.getOrDefault(seatId, "");
            JSONObject seatObj = new JSONObject()
                .put("skill_id", skillId)
                .put("strategist", resolveStrategistName(skillId))
                .put("deployed", field)
                .put("field", field)
                .put("bench", bench)
                .put("equips", equipsArr)
                .put("squad", squadArr)
                .put("bond_round", bondRoundBySeat[seatId])
                .put("active_bonds", bondsToJsonArray(getSeatBonds(seatId), false))
                .put("piece_count", field.length() + bench.length())
                .put("deployed_count", field.length());
            int lv = seatShopLevel(seatId);
            if (lv > 0) seatObj.put("shop_level", lv);
            out.put(String.valueOf(seatId), seatObj);
        }
        return out;
    }

    private static JSONArray ints(int... values) {
        JSONArray array = new JSONArray();
        for (int value : values) array.put(value);
        return array;
    }

    private static void recordPrepTraceFrame(long monoNowMs) {
        try {
            JSONObject frame = new JSONObject();
            int[] reminder = reminders.get(selfSeat);
            frame.put("r", currentRound).put("lv", seatShopLevel(selfSeat))
                .put("c", reminder == null ? -1 : reminder[1]).put("fr", reminder == null ? 0 : reminder[2])
                .put("rq", traceRefreshSeq).put("gt", traceGoodsType).put("sr", traceSpecialRefresh);
            if (reminder != null)
                frame.put("sk", ints(reminder[3] != 0 ? 1 : 0, reminder[4], reminder[5], reminder[6], reminder[7]));
            JSONArray shop = new JSONArray(), pieces = new JSONArray(), equipment = new JSONArray();
            for (int[] good : traceGoods) shop.put(ints(good));
            Map<Integer, Integer> pos = positions.getOrDefault(selfSeat, Collections.emptyMap());
            Map<Integer, int[]> metadata = posMeta.getOrDefault(selfSeat, Collections.emptyMap());
            Map<Integer, List<Integer>> attached = pieceEquipsBySeat.getOrDefault(selfSeat, Collections.emptyMap());
            for (Map.Entry<Integer, Integer> piece : new java.util.TreeMap<>(
                    pieceIds.getOrDefault(selfSeat, Collections.emptyMap())).entrySet()) {
                int inst = piece.getKey();
                int[] flags = metadata.get(inst);
                pieces.put(ints(inst, piece.getValue(), pos.getOrDefault(inst, -1),
                    flags == null ? 0 : flags[0], flags == null ? 0 : flags[1])
                    .put(new JSONArray(attached.getOrDefault(inst, Collections.emptyList()))));
            }
            for (Map.Entry<Integer, Integer> item : new java.util.TreeMap<>(
                    equipInstToIdentBySeat.getOrDefault(selfSeat, Collections.emptyMap())).entrySet())
                equipment.put(ints(item.getKey(), item.getValue()));
            frame.put("sh", shop).put("p", pieces).put("eq", equipment);
            List<int[]> bonds = new ArrayList<>();
            for (String raw : traceRawBonds) {
                if (raw == null || raw.length() < 12) continue;
                int active = Integer.parseInt(raw.substring(0, 2), 16);
                int base = Integer.parseInt(raw.substring(2, 6), 16);
                int temp = Integer.parseInt(raw.substring(6, 10), 16);
                if (active != 0 || base > 0 || temp > 0)
                    bonds.add(new int[] {Integer.parseInt(raw.substring(10, 12), 16), base, temp});
            }
            if (!bonds.isEmpty()) {
                bonds.sort(Comparator.comparingInt(b -> b[0]));
                JSONArray bd = new JSONArray();
                for (int[] bond : bonds) bd.put(ints(bond));
                frame.put("bd", bd);
            }
            StringBuilder sig = new StringBuilder(frame.toString()).append(java.util.Arrays.toString(reminder)).append(traceRawBonds)
                .append(new java.util.TreeMap<>(traceTraps)).append(new java.util.TreeMap<>(pos));
            for (Map.Entry<Integer, int[]> entry : new java.util.TreeMap<>(metadata).entrySet())
                sig.append(entry.getKey()).append(java.util.Arrays.toString(entry.getValue()));
            String signature = sig.toString();
            if (signature.equals(lastTraceSignature)) return;
            if (prepTrace.length() == 0) {
                traceStartMs = monoNowMs;
                if (matchSerial == 0) matchSerial = ++lastMatchSerial;
            }
            traceLastMs = Math.max(traceLastMs, monoNowMs - traceStartMs);
            prepTrace.put(frame.put("s", prepTrace.length() + 1).put("t", traceLastMs));
            lastTraceSignature = signature;
        } catch (org.json.JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String currentTraceJson() {
        try {
            JSONObject result = new JSONObject().put("matchSerial", matchSerial).put("prep_trace", prepTrace);
            if (prepTraceTruncated) result.put("prep_trace_truncated", true);
            return result.toString();
        } catch (org.json.JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    static synchronized String prepTraceJson(int requestedSerial) {
        if (requestedSerial == matchSerial) return currentTraceJson();
        return requestedSerial == prevTraceMatchSerial ? prevPrepTraceJson : "{}";
    }

    private static final String JSON_ERROR = "{\"running\":false,\"status\":\"error\"}";
    private static final class LivePoll {
        final long version = stateVersion;
        final long catalogGeneration;
        final boolean active = running;
        final String state = status, detail = message;
        final JSONObject body;
        int packets, messages;
        long counterAt;
        String text;

        LivePoll(JSONObject body, long catalogGeneration) {
            this.body = body;
            this.catalogGeneration = catalogGeneration;
        }

        boolean current(long generation) {
            return version == stateVersion && catalogGeneration == generation && active == running
                && java.util.Objects.equals(state, status) && java.util.Objects.equals(detail, message);
        }
    }
    private static LivePoll livePoll;

    static synchronized String json() {
        JSONObject body = jsonInternal(true);
        return body != null ? body.toString() : JSON_ERROR;
    }

    static String jsonForLivePoll() { return jsonForLivePoll(System.nanoTime() / 1_000_000L); }

    static synchronized String jsonForLivePoll(long nowMs) {
        LivePoll poll = livePoll;
        // 先取代次，避免汇总期间切槽把旧名称缓存到新槽。
        long generation = StrongholdEnemyCatalog.generation();
        if (poll == null || !poll.current(generation)) {
            JSONObject body = jsonInternal(false);
            if (body == null) return JSON_ERROR;
            poll = new LivePoll(body, generation);
        } else {
            if ((poll.packets == packetCount && poll.messages == messageCount)
                    || nowMs - poll.counterAt < 1200L) return poll.text;
            // 仅计数到期时复用已汇总的战报，避免重算阵容、首领和全波次。
            try {
                poll.body.put("packets", packetCount).put("messages", messageCount).put("updatedAt", lastUpdateAt);
            } catch (org.json.JSONException error) { return JSON_ERROR; }
        }
        poll.text = poll.body.toString();
        poll.counterAt = nowMs;
        poll.packets = packetCount;
        poll.messages = messageCount;
        livePoll = poll;
        return poll.text;
    }

    private static JSONObject jsonInternal(boolean includePrepTrace) {
        try {
            TelemetrySnapshot snap = buildTelemetrySnapshot();
            SelfPeakSummary peakSummary = computeSelfOperatorPeaks();
            JSONObject obj = new JSONObject();
            obj.put("running", running);
            if (!includePrepTrace) {
                obj.put("overlayPresence", snap.presence.name());
                obj.put("inActiveMatch", snap.inMatch() && sessionFresh);
                obj.put("sessionFresh", sessionFresh);
            }
            obj.put("status", status);
            obj.put("message", message);
            obj.put("packets", packetCount);
            obj.put("messages", messageCount);
            obj.put("matchSerial", matchSerial);
            if (matchSerial > 0) obj.put("matchKey", currentMatchKey());
            obj.put("boss_id", bossIdRaw).put("hidden_boss_id", hiddenBossIdRaw)
                .put("prep_trace_count", prepTrace.length());
            if (prepTraceTruncated) obj.put("prep_trace_truncated", true);
            if (includePrepTrace && prepTrace.length() > 0) obj.put("prep_trace", prepTrace);
            obj.put("round_ledger", ledger.json());
            obj.put("stage_id", stageId != null ? stageId : "");
            obj.put("round", currentRound);
            obj.put("phase", phase);
            obj.put("selfSeat", selfSeat);
            obj.put("player_game_states", seatValues(playerGameStates));
            obj.put("player_conn_states", seatValues(playerConnStates));
            obj.put("prep_force_end_ts", prepForceEndTs > 0 ? prepForceEndTs : JSONObject.NULL);
            obj.put("broadcast_milestones", new JSONArray(broadcastMilestones));
            obj.put("prep_pace", paceJson());
            writeStacks(obj);
            obj.put("prep_reminders", reminderJson());
            obj.put("mode_id", modeId);
            obj.put("banned_bonds", new JSONArray(bannedIds));
            List<String> operators = new ArrayList<>();
            JSONArray units = new JSONArray();
            boolean solo = isSoloMode(modeId);
            Set<String> seenCards = new HashSet<>();
            if (solo && !rawBans.isEmpty()) {
                for (ShopGoodSnapshot good : selfShopGoods) if (!good.isEquip) seenCards.add(good.charId);
                for (int ident : pieceHistoryBySeat.getOrDefault(selfSeat, Collections.emptyMap()).values()) {
                    seenCards.add(StrongholdEnemyCatalog.charIdForIdent(ident));
                }
                seenCards.remove("");
            }
            for (Map.Entry<String, List<Integer>> row : rawBans.entrySet()) {
                units.put(new JSONObject().put("bond_id", row.getKey()).put("chess_identifiers", new JSONArray(row.getValue())));
                for (int id : row.getValue()) {
                    String name = StrongholdEnemyCatalog.nameForIdent(id);
                    if (!name.isEmpty() && !operators.contains(name) && !(solo && soloDrawable(id, name, seenCards))) {
                        operators.add(name);
                    }
                }
            }
            obj.put("rawBannedUnits", units);
            obj.put("bannedOperators", new JSONArray(operators));
            obj.put("selfHp", snap.selfHp);
            obj.put("bossHp", snap.boss.bossHp);
            obj.put("bossTotalDamage", snap.boss.teamDamage);
            obj.put("bansConfirmed", bansConfirmed);
            obj.put("bannedCovenants", new JSONArray(bannedCovenants));
            obj.put("forecastRound", snap.forecastRound);
            JSONArray fcArr = new JSONArray();
            for (EnemyCount ec : snap.forecastEnemies) {
                fcArr.put(new JSONObject().put("id", ec.enemyId).put("name", ec.name).put("count", ec.count));
            }
            obj.put("forecastEnemies", fcArr);
            obj.put("forecastText", snap.forecastRound > 0 ? formatSpawnSummary(snap.forecastRound, 5) : "");
            JSONArray nextTwoArr = new JSONArray();
            for (RoundWave w : snap.nextTwoWaves) {
                JSONArray we = new JSONArray();
                for (EnemyCount ec : w.enemies) {
                    we.put(new JSONObject().put("id", ec.enemyId).put("name", ec.name).put("count", ec.count));
                }
                nextTwoArr.put(new JSONObject().put("round", w.round).put("enemies", we));
            }
            obj.put("nextTwoWaves", nextTwoArr);
            JSONArray wavesArr = new JSONArray();
            for (RoundWave w : snap.allWaves) {
                JSONArray we = new JSONArray();
                for (EnemyCount ec : w.enemies) {
                    we.put(new JSONObject().put("id", ec.enemyId).put("name", ec.name).put("count", ec.count));
                }
                wavesArr.put(new JSONObject().put("round", w.round).put("enemies", we));
            }
            obj.put("allWaves", wavesArr);
            JSONObject tiers = new JSONObject();
            for (Map.Entry<Integer, Integer> e : shopLevelBySeat.entrySet()) {
                tiers.put(String.valueOf(e.getKey()), e.getValue());
            }
            obj.put("shopLevels", tiers);
            obj.put("streaks", seatValues(streakBySeat));
            obj.put("lineups", boardLineups(peakSummary));
            obj.put("self_operator_peaks", peakSummary.selfOperatorPeaks);
            obj.put("round_lineups", roundLineupsJson());
            JSONObject bossReports = new JSONObject();
            for (Map.Entry<Integer, JSONObject> e : previousBossReports.entrySet()) bossReports.put(String.valueOf(e.getKey()), e.getValue());
            if (bossRoundNumber > 0) bossReports.put(String.valueOf(bossRoundNumber), bossReport());
            obj.put("bossRounds", bossReports);
            obj.put("defeatedBossRounds", new JSONArray(defeatedBossRounds));

            // 4 席累计双轨态势 + 实时已激活盟约（供安卓 Lite 战报仪直读）
            JSONArray seatsArr = new JSONArray();
            for (SeatLeakRow sr : snap.cumulativeLeak.seats) {
                JSONArray bArr = bondsToJsonArray(sr.bonds, true);
                seatsArr.put(new JSONObject()
                    .put("seat", sr.seat)
                    .put("name", sr.name)
                    .put("isSelf", sr.isSelf)
                    .put("gameState", sr.gameState).put("connState", sr.connState).put("eliminated", sr.eliminated)
                    .put("elimRound", eliminatedAt.get(sr.seat))
                    .put("hp", sr.hp)
                    .put("shopLevel", sr.shopLevel)
                    .put("leaked", sr.leaked)
                    .put("assisted", sr.assisted)
                    .put("covered", sr.covered)
                    .put("escaped", sr.escaped)
                    .put("bonds", bArr));
            }
            obj.put("seats", seatsArr);

            // 按回合 4 人漏兜矩阵（供 Lite 回合矩阵页直读）
            JSONArray roundsArr = new JSONArray();
            List<Integer> roundKeys = new ArrayList<>(leaksByRound.keySet());
            Collections.sort(roundKeys);
            for (int r : roundKeys) {
                LeakSnapshot rs = buildLeakSnapshot(r);
                JSONArray rSeats = new JSONArray();
                for (SeatLeakRow sr : rs.seats) {
                    if (r > eliminatedAt.getOrDefault(sr.seat, 15)) continue;
                    rSeats.put(new JSONObject()
                        .put("seat", sr.seat)
                        .put("leakKnown", sr.leakKnown)
                        .put("assistKnown", sr.assistKnown)
                        .put("escapeKnown", sr.escapeKnown)
                        .put("leaked", sr.leaked)
                        .put("assisted", sr.assisted)
                        .put("covered", sr.covered)
                        .put("escaped", sr.escaped));
                }
                JSONArray rEnemies = new JSONArray();
                for (EnemyCount ec : rs.enemies) {
                    rEnemies.put(new JSONObject().put("id", ec.enemyId).put("name", ec.name).put("count", ec.count));
                }
                RoundLeakRecord rec = leaksByRound.get(r);
                JSONObject rHpCosts = new JSONObject();
                JSONObject rSkippedCosts = new JSONObject();
                if (rec != null) {
                    for (int s = 1; s <= 4; s++) {
                        if (rec.hpCostBySeat[s] > 0) rHpCosts.put(String.valueOf(s), rec.hpCostBySeat[s]);
                        if (rec.skippedHpCostBySeat[s] > 0) rSkippedCosts.put(String.valueOf(s), rec.skippedHpCostBySeat[s]);
                    }
                }
                JSONObject roundObj = new JSONObject()
                    .put("self_kills_by_operator", killsByOperator(rec))
                    .put("assist_kills_by_operator", assistKillsByOperator(r, rec))
                    .put("round", r)
                    .put("totalLeaks", rs.totalLeaks)
                    .put("totalAssisted", rs.totalAssisted)
                    .put("totalEscaped", rs.totalEscaped)
                    .put("seats", rSeats)
                    .put("enemies", rEnemies);
                if (rHpCosts.length() > 0) roundObj.put("hp_costs", rHpCosts);
                if (rSkippedCosts.length() > 0 && !rec.hasHelpEvidence()) roundObj.put("skipped_hp_costs", rSkippedCosts);
                roundsArr.put(roundObj);
            }
            obj.put("rounds", roundsArr);

            // Boss MMO 排行榜快照
            JSONObject bossObj = new JSONObject();
            bossObj.put("enemyId", snap.boss.bossEnemyId);
            bossObj.put("name", snap.boss.bossName);
            bossObj.put("hp", snap.boss.bossHp);
            bossObj.put("maxHp", snap.boss.bossMaxHp);
            bossObj.put("hpPct", snap.boss.hpPct);
            bossObj.put("teamDamage", snap.boss.teamDamage);
            bossObj.put("teamDps", snap.boss.teamDps);
            bossObj.put("elapsedSec", snap.boss.elapsedSec);
            if (currentRound == bossRoundNumber) bossFrames.timeline.putPeak(bossObj);
            JSONArray bpArr = new JSONArray();
            for (BossPlayerRow bp : snap.boss.players) {
                bpArr.put(new JSONObject()
                    .put("rank", bp.rank)
                    .put("seat", bp.seat)
                    .put("name", bp.name)
                    .put("isSelf", bp.isSelf)
                    .put("isLowerBound", bp.isLowerBound)
                    .put("damage", bp.damage)
                    .put("dps", bp.dps)
                    .put("bossHpPct", bp.bossHpPct)
                    .put("sharePct", bp.sharePct));
            }
            bossObj.put("players", bpArr);
            obj.put("boss", bossObj);

            // 去重实时事件流水 Logs（最新 80 条，倒序）
            obj.put("logSeq", logSeq);
            JSONArray logsArr = new JSONArray();
            for (EventLogEntry le : getRecentLogs(80)) {
                logsArr.put(new JSONObject()
                    .put("seq", le.seq)
                    .put("ts", le.tsMs)
                    .put("round", le.round)
                    .put("kind", le.kind)
                    .put("actorSeat", le.actorSeat)
                    .put("actorName", le.actorName)
                    .put("targetSeat", le.targetSeat)
                    .put("targetName", le.targetName)
                    .put("enemyId", le.enemyId)
                    .put("enemyName", le.enemyName)
                    .put("count", le.count)
                    .put("detail", le.detail));
            }
            obj.put("logs", logsArr);

            JSONObject leak = new JSONObject();
            leak.put("round", snap.currentRoundLeak.round);
            leak.put("totalLeaks", snap.currentRoundLeak.totalLeaks);
            leak.put("assistKills", snap.currentRoundLeak.totalAssisted);
            leak.put("uncoveredLeaks", snap.currentRoundLeak.totalEscaped);
            leak.put("cumLeaks", snap.cumulativeLeak.totalLeaks);
            leak.put("cumAssisted", snap.cumulativeLeak.totalAssisted);
            leak.put("cumEscaped", snap.cumulativeLeak.totalEscaped);
            leak.put("summary", formatLeakSummary());
            JSONArray leakList = new JSONArray();
            for (EnemyCount ec : snap.currentRoundLeak.enemies) {
                leakList.put(new JSONObject().put("id", ec.enemyId).put("name", ec.name).put("count", ec.count));
            }
            leak.put("enemies", leakList);
            JSONArray cumulativeEnemies = new JSONArray();
            for (EnemyCount ec : snap.cumulativeLeak.enemies) {
                cumulativeEnemies.put(new JSONObject().put("id", ec.enemyId).put("name", ec.name).put("count", ec.count));
            }
            leak.put("cumEnemies", cumulativeEnemies);
            obj.put("leak", leak);
            obj.put("updatedAt", lastUpdateAt);
            return obj;
        } catch (Exception ignored) {
            return null;
        }
    }
}
