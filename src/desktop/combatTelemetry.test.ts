// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import { buildSync } from 'esbuild';
import test from 'node:test';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultBossRound, readBattleReport, reportBossRounds, reportLeader } from './battleReportData';
import { renderBattleReportHtml } from './battleReportDocument';
import { summarizeBattleReport } from './battleReportExport';
import { isSeatEliminatedInRound, roundOutcome } from './battleRoundOutcome';
import {
  BattleReportTelemetry,
  buildDpsAreaChartModel,
  buildDpsReadout,
  telemetrySeatFilter,
  CompactOperatorBadge,
  SeatLineupsStrip,
} from './BattleReportTelemetry';
import { BossDamage } from './BattleReportPanels';
import { computeTelemetryAllocatedRows } from './bossAttribution';
import { NpcapSetupBanner } from './NpcapSetupBanner';
import { updateLiveReport } from './battleReports';
import { ReportPersistence } from './useReportPersistence';
import { bossGap, bossPeak } from '../../tests/fixtures/round-ledger-vectors.json';
import { SeatTelemetryStrip } from './SeatTelemetryStrip';
import {
  SCOPE_LABELS,
  formatTelemetryRate,
  formatTelemetryTotal,
  isSoloMode,
  isSoloStageMode,
  operatorRateForCaliber,
  readBossRoundCurves,
  readCombatTelemetry,
  readDeckPool,
  readSeatLineups,
  telemetryDamage,
  telemetryDuration,
} from './combatTelemetry';
import {
  computeEquipOdds,
  computeOperatorOdds,
  computeWishlistSummary,
  hypergeometricAtLeastOne,
  poolCopiesAtExactTier,
  poolCopiesUpToTier,
  getOperatorUpgradeNum,
} from './deckPoolMath';
import { computeSeatCovenants, shortCovenantName, visibleSeatCovenants } from './covenantBonds';
import { HUD_SCALE_SPECS, buildSeatTelemetryMetrics, buildHudBossTeamData, buildHudCompanionOverlayData, buildHudLeakData, mergeProtocolBossOperatorRows } from './hudTelemetryViewModel';
import { buildSmoothSplinePath, contrastInkForHex, formatAxisNumber, getThemeChartPalette, niceTicks } from './prtsChartKit';
import { observeDocumentTheme, RoundMatrix } from './BattleReportRounds';
import { resolveEquipIconIndex } from './EquipIcon';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { isSecondScreenActive } from '../mobile/webCompanionModel';
import { demoReport } from './demo/battleReportFixture';
import { buildHudDemoPreview } from './demo/hudDemoFixture';
import { computeEffectiveDps } from '../mobile/MobileDpsEstimator';
import { parseSettlementQuickText } from '../mobile/settlementQuickParse';
import { emptySession, mobileReducer } from '../mobile/mobileSession';

test('unknown capacity invalidates affected odds without hiding verified stock', () => {
  const pool = readDeckPool({
    mode_id: 'mode_multi_abyss', is_single: false,
    operators: [
      { char_id: 'overflow', tier: 5, total_copies: 8, taken_total: 9, remaining: 0 },
      { char_id: 'unknown', tier: 5, total_copies: 8, taken_total: 2, remaining: null },
      { char_id: 'flagged', tier: 5, total_copies: 8, taken_total: 1, remaining: 7, capacity_unverified: true },
      { char_id: 'verified', tier: 5, total_copies: 16, taken_total: 4 },
      { char_id: 'other', tier: 5, total_copies: 8, taken_total: 0, remaining: 8 },
    ],
    tier_summary: [{ tier: 5, total_copies: 48, taken_copies: 16, remaining_copies: 20 }],
  });
  assert.ok(pool);
  assert.deepEqual(pool.operators.map(op => op.remaining), [null, null, null, 12, 8]);
  assert.equal(pool.tierSummary[0].capacityUnverified, true);
  assert.equal(pool.operators[0].takenTotal, 9);
  for (const op of pool.operators.slice(0, 3)) {
    const odds = computeOperatorOdds(pool, op, 5);
    assert.equal(odds.status, 'unverified');
    assert.equal(odds.nextTierRollProb, null);
    assert.equal(odds.tripleDiscoverProb, null);
  }
  assert.equal(poolCopiesUpToTier(pool, 5), 20);
  const verified = pool.operators[3];
  for (const level of [5, 6]) {
    const odds = computeOperatorOdds(pool, verified, level);
    assert.equal(odds.status, 'healthy');
    assert.equal(odds.operator.remaining, 12);
    assert.equal(odds.oddsReliable, false);
    assert.deepEqual([odds.singleSlotProb, odds.perRollProb, odds.fiveRollProb, odds.tenRollProb,
      odds.expectedRolls, odds.nextTierRollProb], [null, null, null, null, null, null]);
    const wish = computeWishlistSummary(pool, level, new Set(['verified']), new Set());
    assert.equal(wish.oddsReliable, false);
    assert.deepEqual([wish.anyWishOperatorPerRoll, wish.anyWishOperatorFiveRolls,
      wish.anyWishOperatorExpectedRolls, wish.nextLevelAnyWishPerRoll], [null, null, null, null]);
  }
  const lower = { ...verified, charId: 'lower', tier: 4 };
  const higher = { ...verified, charId: 'higher', tier: 6 };
  const tiers = { ...pool, operators: [...pool.operators, lower, higher] };
  assert.equal(computeOperatorOdds(tiers, lower, 4).oddsReliable, true);
  assert.equal(computeOperatorOdds(tiers, lower, 4).nextTierRollProb, null);
  assert.equal(computeOperatorOdds(tiers, verified, 4).tripleDiscoverProb, null);
  assert.equal(computeOperatorOdds(tiers, higher, 5).tripleDiscoverProb, 1);
  assert.equal(computeWishlistSummary(tiers, 4, new Set(['lower']), new Set()).nextLevelAnyWishPerRoll, null);
  const clean = { ...pool, operators: pool.operators.slice(3) };
  assert.equal(computeOperatorOdds(clean, verified, 5).singleSlotProb, 12 / 20);
  assert.equal(getOperatorUpgradeNum('char_274_astesi', '星极'), 2);
  assert.equal(getOperatorUpgradeNum('', '星极'), 2);
  assert.equal(getOperatorUpgradeNum('char_193_frostl', '霜叶'), 3);
});

test('only the selected seat contributes personal DIY copies to roll and discover denominators', () => {
  const pool = readDeckPool({
    mode_id: 'mode_multi_normal', is_single: false,
    operators: [
      { char_id: 'common', tier: 5, total_copies: 16, remaining: 10 },
      { char_id: 'personal', tier: 5, total_copies: 8, remaining: 4, personal_seat: 1 },
      { char_id: 'personal', tier: 5, total_copies: 8, remaining: 7, personal_seat: 2 },
      { char_id: 'unknown', tier: 5, total_copies: 8, remaining: null, personal_seat: 2 },
    ],
  });
  assert.ok(pool);
  const [shared, mine, other] = pool.operators;
  assert.equal(poolCopiesUpToTier(pool, 6), 10);
  assert.equal(poolCopiesAtExactTier(pool, 5, null), 10);
  assert.equal(poolCopiesAtExactTier(pool, 5, 1), 14);
  assert.equal(poolCopiesUpToTier(pool, 6, 2), 17);
  assert.equal(computeOperatorOdds(pool, shared, 5).oddsReliable, false);
  assert.equal(computeOperatorOdds(pool, mine, 4).tripleDiscoverProb, null);
  assert.equal(computeOperatorOdds(pool, mine, 5, 1).singleSlotProb, 4 / 14);
  assert.equal(computeOperatorOdds(pool, other, 5, 1).perRollProb, null);
  assert.equal(computeOperatorOdds(pool, shared, 5, 2).oddsReliable, false);
  const ids = new Set(['personal']);
  assert.equal(computeWishlistSummary(pool, 5, ids, new Set()).anyWishOperatorPerRoll, null);
  const mineOnly = computeWishlistSummary(pool, 5, ids, new Set(), 1);
  assert.equal(mineOnly.wishlistOperatorRemaining, 4);
  assert.equal(mineOnly.operatorOdds.length, 1);
  assert.equal(mineOnly.anyWishOperatorPerRoll, hypergeometricAtLeastOne(14, 4, mineOnly.charSlots));
});

const css = readFileSync(new URL('./battleReportDocument.css', import.meta.url), 'utf8');

test('solo stage demo report parses 4-channel operator telemetry, summons, devices and exports cleanly', () => {
  const raw = demoReport('solo_dps');
  const report = readBattleReport(raw);
  assert.equal(isSoloStageMode(report.mode), true);
  assert.equal(isSoloMode(report.mode), true);
  assert.equal(isSoloMode('mode_single_4'), true);
  assert.equal(isSoloMode('mode_training_2'), true);
  assert.equal(isSoloMode('mode_multi_hard'), false);
  assert.equal(SCOPE_LABELS.solo_stronghold, 'SOLO · 独立模拟');
  assert.ok(report.telemetry);
  assert.equal(report.telemetry.operators.length, 4);
  assert.equal(report.telemetry.operators[0].name, '维什戴尔');
  assert.equal(report.telemetry.operators[0].children[0].name, '魂影残响');
  assert.equal(report.telemetry.stageDevices[0].name, '源石祭坛');
  assert.equal(operatorRateForCaliber(report.telemetry.operators[0], 'active', 'damage'), 5420);
  assert.equal(operatorRateForCaliber(report.telemetry.operators[3], 'pulse', 'healing'), 1450);

  const summary = summarizeBattleReport(
    { label: '单人演习 1', seenAt: Date.now() - 60_000 },
    report,
    false,
    new Date(2026, 10, 24, 20, 0),
  );
  assert.equal(summary.soloStage, true);
  assert.equal(summary.telemetryOperators.length, 4);
  const html = renderBattleReportHtml(summary, css);
  assert.match(html, /干员伤害统计明细/);
  assert.match(html, /维什戴尔/);
  assert.match(html, /5,420 \/s/);
  assert.doesNotMatch(html, /四人战绩总览/);
});

test('midstream coverage uses >= lower-bound prefix and seat lineups parse banned slots', () => {
  const tele = readCombatTelemetry({
    scope: 'coop_defense',
    coverage: 'midstream',
    retained_round: 5,
    operators: [{ char_id: 'char_4133_logos', name: '逻各斯', total_damage: 85000, arts: 85000, share_ratio: 1 }],
  });
  assert.ok(tele);
  assert.equal(tele.coverage, 'midstream');
  assert.equal(tele.retainedRound, 5);
  assert.equal(formatTelemetryTotal(85000, true), '≥8.5万');
  assert.equal(formatTelemetryTotal(10000), '1万');
  assert.equal(formatTelemetryTotal(9999), '9,999');
  assert.equal(formatTelemetryRate(85000), '8.5万/s');
  assert.equal(formatTelemetryRate(84000), '8.4万/s');
  assert.equal(formatTelemetryRate(212000), '21.2万/s');
  assert.equal(formatTelemetryRate(5420), '5,420 /s');
  assert.equal(formatTelemetryRate(null), '—');

  const lineups = readSeatLineups({
    2: {
      round: 8,
      shop_level: 5,
      strategist: '凯尔希',
      piece_count: 7,
      deployed_count: 6,
      squad: [
        { chess_id: 'c1', char_id: 'char_1035_wisdel', name: '维什戴尔', bonds: ['sargonShip'], is_banned: false },
        { chess_id: 'c2', char_id: 'char_4133_logos', name: '逻各斯', bonds: ['arcaneShip'], is_banned: true },
      ],
    },
  });
  assert.equal(lineups[2].shopLevel, 5);
  assert.equal(lineups[2].strategist, '凯尔希');
  assert.deepEqual(lineups[2].squad[0].covenants, ['萨尔贡']);
  assert.equal(lineups[2].squad[1].isBanned, true);
});

test('mobile effective DPS estimator flags physical polishing and mobile quick-fill / capture reducer work accurately', () => {
  const polished = computeEffectiveDps({
    damageType: 'physical',
    baseAtk: 600,
    covenantAtkPct: 20,
    skillMultiplier: 1.0,
    hitsPerAttack: 3,
    interval: 1.0,
    enemyDef: 1500,
    enemyRes: 30,
    defShredPct: 0,
    resShredFlat: 0,
  });
  assert.equal(polished.polishing, true);
  assert.equal(polished.postHit, 36); // 5% floor of 720

  const shredded = computeEffectiveDps({
    damageType: 'physical',
    baseAtk: 850,
    covenantAtkPct: 150,
    skillMultiplier: 2.2,
    hitsPerAttack: 3,
    interval: 2.8,
    enemyDef: 1500,
    enemyRes: 30,
    defShredPct: 40,
    resShredFlat: 0,
  });
  assert.equal(shredded.polishing, false);
  assert.ok(shredded.effectiveDps > 3500);

  const parsed = parseSettlementQuickText('第14回合 漏怪 2 协防 6 Boss伤害 148,500 占比 36.5%');
  assert.deepEqual(parsed, {
    round: 14,
    leaks: 2,
    helps: 6,
    boss: 148500,
    note: '结算占比 36.5%',
  });

  const synced = mobileReducer(emptySession(), {
    type: 'applyCaptureSync',
    matchSerial: 1,
    bansConfirmed: true,
    bannedCovenants: ['阿戈尔', '奥术', '未知假词条'],
    round: 9,
  });
  assert.deepEqual(synced.bans.bannedCovenants, ['阿戈尔', '奥术']);
  assert.equal(synced.scanComplete, true);
});

test('quick_r9 solo mode detects dynamic R9 Boss, solo round outcomes, and translated operators/strategist', () => {
  const report = readBattleReport(demoReport('quick_r9'));
  assert.equal(report.difficulty, '极速模拟');
  assert.equal(isSoloMode(report.mode), true);
  assert.deepEqual(reportBossRounds(report), [9]);
  assert.equal(defaultBossRound(report), 9);
  assert.equal(reportLeader(report, 9)?.name, '假想敌：管');

  const r3 = report.rounds.find(r => r.number === 3)!;
  const r9 = report.rounds.find(r => r.number === 9)!;
  assert.equal(roundOutcome(r3, report, 1, false).label, '本路零漏');
  assert.equal(roundOutcome(r9, report, 1, true).label, '首领攻坚中');
  assert.equal(roundOutcome(r9, { ...report, defeatedBossRounds: [9] }, 1, false).label, '已击败首领');
  assert.equal(report.lineups[1].strategist, '阿米娅·众志合一');
  assert.equal(report.lineups[1].deployed.some(u => u.name === '黑键'), true);
  assert.equal(report.lineups[1].deployed.some(u => u.name === '车尔尼'), true);
  assert.equal(report.telemetry?.operators[0].name, '黑键');
  assert.ok((report.telemetry?.timeline.length ?? 0) >= 4);
});

test('coop_elim tracks eliminated seat, clean board lineup, and deck pool hypergeometric roll probabilities', () => {
  const report = readBattleReport(demoReport('coop_elim'));
  assert.equal(report.eliminated[2], 5);
  assert.equal(isSeatEliminatedInRound(report, 2, 5), false);
  assert.equal(isSeatEliminatedInRound(report, 2, 6), true);
  assert.equal(report.lineups[1].strategist, '阿米娅·众志合一');
  assert.equal(report.lineups[1].deployed.length, 4);
  assert.equal(report.lineups[1].bench.length, 1);
  assert.equal(report.lineups[1].equips.length, 1);

  const pool = report.deckPool ?? readDeckPool(null);
  assert.ok(pool);
  assert.equal(report.lineups[1].shopLevel, 4);
  assert.ok(pool.operators.length >= 6);

  // Exact hypergeometric check: 4 copies in 10 cards, 2 draws -> 1 - (6/10)*(5/9) = 2/3
  assert.ok(Math.abs(hypergeometricAtLeastOne(10, 4, 2) - 2 / 3) < 1e-12);

  const wisdel = pool.operators.find(o => o.name === '维什戴尔');
  assert.ok(wisdel);
  assert.equal(wisdel.remaining, 0);
  // At shop level 6 wisdel is unlocked but empty; at level 4 wisdel is tier 6 (locked)
  assert.equal(computeOperatorOdds(pool, wisdel, 4).status, 'locked');
  assert.equal(computeOperatorOdds(pool, wisdel, 6).status, 'empty');
  assert.equal(computeOperatorOdds(pool, wisdel, 6).perRollProb, 0);

  const ebnhlz = pool.operators.find(o => o.name === '黑键');
  assert.ok(ebnhlz);
  const ebOdds = computeOperatorOdds(pool, ebnhlz, 4);
  assert.equal(ebOdds.unlocked, true);
  assert.ok(ebOdds.oddsReliable);
  assert.ok(ebOdds.perRollProb > 0 && ebOdds.perRollProb < 1);
  assert.ok(ebOdds.fiveRollProb > ebOdds.perRollProb);
  assert.ok(ebOdds.expectedRolls !== null && ebOdds.expectedRolls > 1);

  const shu = pool.operators.find(o => o.name === '黍');
  assert.ok(shu);
  // Tier 5 at level 4: locked for normal roll, but eligible for triple discover (discoverTier = 5)
  const shuOdds = computeOperatorOdds(pool, shu, 4);
  assert.equal(shuOdds.unlocked, false);
  assert.ok(shuOdds.tripleDiscoverProb !== null && shuOdds.tripleDiscoverProb > 0);

  if (pool.equips.length > 0) {
    const eqOdds = computeEquipOdds(pool, pool.equips[0], 4);
    assert.equal(eqOdds.unlocked, true);
    assert.ok(eqOdds.perRollProb > 0);
  }

  const summary = computeWishlistSummary(
    pool,
    4,
    new Set([ebnhlz.charId, shu.charId]),
    new Set(pool.equips.slice(0, 1).map(e => e.trapId)),
  );
  assert.equal(summary.shopLevel, 4);
  assert.equal(summary.nextLevelShopLevel, 5);
  assert.ok(summary.oddsReliable);
  assert.ok(summary.anyWishOperatorPerRoll > 0);
  assert.ok(summary.nextLevelAnyWishPerRoll !== null && summary.nextLevelAnyWishPerRoll > 0);

  const scale = niceTicks(52400, 4);
  assert.equal(scale.ticks[0], 0);
  assert.ok(scale.top >= 52400 && scale.ticks.at(-1) === scale.top);
  assert.equal(formatAxisNumber(20000), '2万');
  assert.equal(formatAxisNumber(1500), '1.5k');
  const spline = buildSmoothSplinePath([
    { x: 0, y: 100 },
    { x: 50, y: 40 },
    { x: 100, y: 80 },
    { x: 150, y: 20 },
  ]);
  assert.match(spline, /^M 0\.0,100\.0 C /);

  assert.notEqual(resolveEquipIconIndex('trap_1041_acarm041', '维式重锤'), undefined);
  assert.notEqual(resolveEquipIconIndex('trap_1066_acarm066', '盟约之币'), undefined);
  assert.notEqual(resolveEquipIconIndex('trap_1048_acarm048', '奥术法阵'), undefined);
  assert.ok(resolveOperatorAvatars('“暴躁铁皮”')[0]?.avatarUrl?.includes('%E6%9A%B4%E8%BA%81%E9%93%81%E7%9A%AE'));
  assert.ok(resolveOperatorAvatars('"暴躁铁皮"')[0]?.avatarUrl?.includes('%E6%9A%B4%E8%BA%81%E9%93%81%E7%9A%AE'));
  assert.ok(resolveOperatorAvatars('盟约·辅助干员')[0]?.avatarUrl?.includes('Pith'));
  assert.equal(isSecondScreenActive(null), false);
  assert.equal(
    isSecondScreenActive({
      active: true,
      status: 'connected',
      host: '192.168.1.10',
      port: 39527,
      error: '',
      lastSyncAt: Date.now(),
      peerProduct: 'PRTS',
      payload: null,
    }),
    true,
  );
  assert.equal(
    isSecondScreenActive({
      active: false,
      status: 'idle',
      host: '',
      port: 39527,
      error: '',
      lastSyncAt: 0,
      peerProduct: '',
      payload: null,
    }),
    false,
  );
});

test('同屏四席：总层不重复加临时层，附加盟约按席隔离，更正不沿用峰值', () => {
  const precision = {bond_id: 'preciShip', active: true, count: 2};
  const lines = readSeatLineups({
    1: {round: 6, active_bonds: [precision]},
    2: {round: 6, active_bonds: [{bond_id: 'siracusaShip', active: true, stacks: 15}]},
    3: {round: 6, active_bonds: [{bond_id: 'suntShip', active: true, count: 2}]},
    4: {round: 6, active_bonds: [{bond_id: 'siracusaShip', active: true, base_stacks: 15, temp_stacks: 15, stacks: 30},
      precision, {bond_id: 'soloShip', count: 1, active: true}]},
  }, 6);
  const values = (seat: number) => Object.fromEntries(visibleSeatCovenants(lines[seat]).shown.map(b => [b.name, b.count]));
  assert.deepEqual(values(4), {叙拉古: 30, 精准: 2, 独行: 1});
  assert.deepEqual(values(1), {精准: 2});
  assert.deepEqual(values(2), {叙拉古: 15});
  assert.deepEqual(values(3), {绝技: 2});
});

test('computeSeatCovenants deduplicates deployed copies, applies transfer equip +1, and handles soloShip=1', () => {
  assert.deepEqual(computeSeatCovenants(undefined, null), []);
  assert.equal(shortCovenantName('卡西米尔'), '卡西');
  assert.equal(shortCovenantName('精准'), '精准');

  const pool = readDeckPool({
    mode_id: 'mode_multi_hard',
    is_single: false,
    operators: [
      { char_id: 'char_a', name: '干员A', tier: 3, bonds: ['egirShip', 'preciShip'], total_copies: 10, taken_total: 2, remaining: 8 },
      { char_id: 'char_b', name: '干员B', tier: 4, bonds: ['egirShip', 'preciShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_solo', name: '孤狼', tier: 5, bonds: ['soloShip'], total_copies: 8, taken_total: 1, remaining: 7 },
    ],
    equips: [
      { trap_id: 'trap_egir', chess_id: 'chess_trap_egir', name: '阿戈尔之徽', tier: 4, item_type: 'EQUIP', give_bond_id: 'egirShip', taken_total: 1 },
    ],
  });
  assert.ok(pool);

  const lineups = readSeatLineups({
    1: {
      round: 7,
      shop_level: 4,
      piece_count: 4,
      deployed_count: 4,
      deployed: [
        { inst_id: 1, chess_id: 'c_a1', char_id: 'char_a', name: '干员A', tier: 3, is_golden: false },
        { inst_id: 2, chess_id: 'c_a2', char_id: 'char_a', name: '干员A', tier: 3, is_golden: false }, // duplicate copy on board!
        { inst_id: 3, chess_id: 'c_b1', char_id: 'char_b', name: '干员B', tier: 4, is_golden: false },
        { inst_id: 4, chess_id: 'c_s1', char_id: 'char_solo', name: '孤狼', tier: 5, is_golden: true },
      ],
      bench: [],
      equips: [
        { inst_id: 99, identifier: 99, chess_id: 'chess_trap_egir', trap_id: 'trap_egir', name: '阿戈尔之徽', tier: 4, is_golden: false, item_type: 'EQUIP' },
      ],
      shop_goods: [],
      squad: [],
    },
  });

  const bonds = computeSeatCovenants(lineups[1], pool);
  const egir = bonds.find(b => b.name === '阿戈尔');
  const preci = bonds.find(b => b.name === '精准');
  const solo = bonds.find(b => b.name === '独行');
  assert.ok(egir && preci && solo);
  // 2 unique egir operators + 1 transfer equip = 3 (>= threshold 3 -> active!)
  assert.equal(egir.count, 3);
  assert.equal(egir.active, true);
  // 2 unique preci operators (duplicate char_a ignored!) -> 2 (>= threshold 2 -> active!)
  assert.equal(preci.count, 2);
  assert.equal(preci.active, true);
  // 1 soloShip operator -> active when count === 1
  assert.equal(solo.count, 1);
  assert.equal(solo.active, true);

  const capped = visibleSeatCovenants(lineups[1], pool, 2);
  assert.equal(capped.shown.length, 2);
  assert.equal(capped.hiddenCount, 1);
});

test('computeSeatCovenants normalizes smart quotes and falls back to operatorReference catalog without squad/pool', () => {
  const lineups = readSeatLineups({
    1: {
      round: 8,
      shop_level: 4,
      piece_count: 3,
      deployed_count: 3,
      deployed: [
        { inst_id: 1, chess_id: '', char_id: 'char_pramanix_2', name: '“圣聆初雪”', tier: 6, is_golden: false },
        { inst_id: 2, chess_id: '', char_id: 'char_4046_ebnhlz', name: '黑键', tier: 4, is_golden: false },
        { inst_id: 3, chess_id: '', char_id: 'char_367_swllow', name: '灰喉', tier: 1, is_golden: false },
      ],
      bench: [],
      equips: [],
      shop_goods: [],
      squad: [],
    },
    3: {
      round: 8,
      shop_level: 4,
      piece_count: 3,
      deployed_count: 3,
      deployed: [
        { inst_id: 4, chess_id: '', char_id: 'char_zheya', name: '折桠', tier: 1, is_golden: false },
        { inst_id: 5, chess_id: '', char_id: 'char_lethes', name: '烈夏', tier: 3, is_golden: false },
        { inst_id: 6, chess_id: '', char_id: 'char_istina', name: '真理', tier: 3, is_golden: false },
      ],
      bench: [],
      equips: [],
      shop_goods: [],
      squad: [],
    },
  });
  const s1Bonds = computeSeatCovenants(lineups[1], null);
  const preci = s1Bonds.find(b => b.name === '精准');
  assert.ok(preci && preci.count === 1 && !preci.active);
  assert.ok(s1Bonds.some(b => b.name === '奥术' && b.count === 1));

  const s3Bonds = computeSeatCovenants(lineups[3], null);
  const ursus = s3Bonds.find(b => b.name === '乌萨斯');
  assert.ok(ursus && ursus.count === 3 && ursus.active);
});

function roundScopeFixture() {
  const zero = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const settled = { phase: 'settle', leaks_status: 'reported', leaks: zero, assists_status: 'reported', assists_others: zero };
  return readBattleReport({
    capture: { match: 910, round: 9, self: 1, phase: 'prep' }, players: {}, battle_config: { mode_id: 'mode_multi_hard' },
    rounds: {
      1: { ...settled, leaks: { ...zero, 1: 3 }, assists_others: { ...zero, 2: 2 }, uncovered_status: 'reported', uncovered_leaks: { 1: 1 } },
      2: { ...settled, self_leaks: 0 },
      5: { phase: 'assist', self_leaks: 2, leaks: { 1: 6 }, assists_status: 'unknown' },
      9: { phase: 'prep' },
    },
  });
}

test('RoundMatrix trend keeps missing metrics distinct from zero in titles, labels and bar values', () => {
  const report = roundScopeFixture();
  const render = (data: typeof report, seat: number | null = 1) => renderToStaticMarkup(
    createElement(RoundMatrix, { report: data, seat, live: true, onPreview: () => {} }));
  const html = render(report);
  assert.match(html, /aria-label="选择 R9，漏怪 未知，兜底 未知"><title>R9 · 漏 — \/ 兜 —<\/title>/);
  assert.match(html, /aria-label="选择 R2，漏怪 0，兜底 0"><title>R2 · 漏 0 \/ 兜 \+0<\/title>/);
  assert.match(html, /aria-label="选择 R5，漏怪 2，兜底 未知"><title>R5 · 漏 2 \/ 兜 —<\/title>/);
  assert.match(render(report, null), /<title>R5 · 漏 2 \/ 兜 —<\/title>/);
  assert.match(render({ ...report, mode: 'mode_single_4' }), /<title>R9 · 漏 —<\/title>/);

  const lower = readBattleReport({ capture: { self: 1 }, players: {}, rounds: {
    1: { leak_minimums: { 1: 2 } }, 2: { skipped_hp_costs: { 1: 5 } }, 3: { assists_others: { 1: 1 } },
  } });
  const partial = render(lower);
  assert.match(partial, /选择 R1，漏怪 ≥2，兜底 未知.*<title>R1 · 漏 ≥2 \/ 兜 —<\/title>.*>≥2<\/text>/);
  assert.match(partial, /<title>R2 · 漏 ≈5 \/ 兜 —<\/title>/);
  assert.match(partial, /<title>R3 · 漏 — \/ 兜 \+1<\/title>/);
  assert.doesNotMatch(render({ ...report, rounds: report.rounds.slice(0, 1) }), /d-round-trend/);
  assert.doesNotMatch(render({ ...report, rounds: report.rounds.slice(1), eliminated: { 1: 2 } }), /d-round-trend/);
  const eliminated = render({ ...report, eliminated: { 1: 2 } });
  assert.match(eliminated, /<title>R2 · 漏 0 \/ 兜 \+0<\/title>/);
  assert.match(eliminated, /选择 R5（已淘汰）"><title>R5（已淘汰）<\/title>/);
});

test('SeatTelemetryStrip: R9 prep, absent rounds, explicit zero and independent partial settlements', () => {
  const report = roundScopeFixture();
  const render = (data: typeof report) => renderToStaticMarkup(createElement(SeatTelemetryStrip, { report: data, focusSeat: 1, live: true }));
  for (const round of [8, 9]) {
    const { cards, team } = buildSeatTelemetryMetrics(report, round);
    assert.deepEqual(team, { leaks: undefined, assists: undefined, escaped: undefined });
    assert.ok(cards.every(c => !c.leaks && !c.assists && !c.escaped && !c.covered));
    const html = render({ ...report, rounds: report.rounds.filter(r => r.number === round) });
    assert.match(html, />漏 —<.*>兜 —<.*>逃 —</);
    assert.equal(html.match(/class="d-unified-bar-val">—</g)?.length, 8);
    assert.doesNotMatch(html, /零逃|NaN|class="is-(?:covered|escaped|assist)"/);
  }
  const zero = render({ ...report, current: 1, rounds: [{ ...report.rounds[1], number: 1 }] });
  assert.match(zero, />漏 0<.*>兜 0<.*>零逃</);
  assert.equal(zero.match(/class="d-unified-bar-val">0</g)?.length, 8);
  const pending = buildSeatTelemetryMetrics(report, 5);
  assert.equal(pending.team.leaks?.value, 2);
  assert.equal(pending.cards[0].covered, 0);
  assert.equal(pending.team.assists, undefined);
  assert.equal(pending.team.escaped, undefined);
  assert.match(render(report), />漏 5<.*>兜 2<.*>逃 1</);
  assert.match(render({ ...report, rounds: report.rounds.slice(1) }), />逃 —</);
});

test('主窗和 HUD 跨回合缺包不沿用前一回合的零；自补不当作队友兜底', () => {
  const zero = { 1: 0, 2: 0 };
  const parsed = readBattleReport({ capture: { self: 1, round: 3 }, players: { 1: 'P1', 2: 'P2' }, rounds: {
    1: { phase: 'settle', leaks: zero, leaks_status: 'reported', assists_others: zero },
    3: { phase: 'assist', self_leaks: 1, assist_pairs: [{ owner: 1, killer: 1, count: 1 }] },
  } });
  const stats = buildSeatTelemetryMetrics(parsed, 'all');
  assert.equal(stats.cards[0].covered, 0);
  assert.equal(stats.cards[1].leaks, undefined);
  assert.equal(stats.team.escaped, undefined);
  const hud = buildHudLeakData({ parsed, leakCumulative: true, leakSelectedRound: 3, soloMode: false, selfSeat: 1 });
  assert.equal(hud.totalLeaks, 1);
  assert.equal(hud.escapesKnown, false);
  assert.equal(hud.cards[1].leakKnown, false);
  assert.equal(buildSeatTelemetryMetrics(parsed, 1).team.escaped?.value, 0);
});

test('SeatTelemetryStrip counts the elimination round, ignores later rows and preserves lower bounds', () => {
  const report = readBattleReport({ capture: { self: 1, round: 4 }, players: {}, eliminated: { 2: 2 }, rounds: {
    1: { self_leaks: 0, hp_costs: { 3: 4 } },
    2: { leak_minimums: { 2: 3 }, uncovered_status: 'observed', uncovered_leaks: { 2: 1 }, assist_pairs: [{ killer: 1, owner: 2, count: 1 }] },
    3: { leaks: { 2: 9 }, assists_others: { 2: 9 }, uncovered_leaks: { 2: 9 } },
    4: { self_leaks: 1, uncovered_status: 'reported', uncovered_leaks: {} },
  } });
  const first = buildSeatTelemetryMetrics(report, 1);
  assert.equal(first.cards[0].leaks?.value, 0);
  assert.equal(first.cards[2].leaks, undefined);
  assert.equal(first.team.leaks, undefined);
  assert.equal(first.team.escaped, undefined);
  const second = buildSeatTelemetryMetrics(report, 2);
  assert.deepEqual(second.cards[1].leaks, { value: 3, quality: 'minimum' });
  assert.equal(second.cards[1].covered, 1);
  assert.equal(buildSeatTelemetryMetrics(report, 3).team.escaped, undefined);
  assert.equal(buildSeatTelemetryMetrics(report, 4).team.escaped?.value, 0);
  const html = renderToStaticMarkup(createElement(SeatTelemetryStrip, { report, focusSeat: 1 }));
  assert.match(html, />漏 ≥4<.*>兜 1<.*>逃 ≥1</);
  assert.match(html, /R2淘汰.*持卡已回流共享池/);
});

test('R8 all-players-leaked uses roundMetrics/skippedCosts and prevents false 零逃 in HUD & SeatTelemetryStrip', () => {
  assert.deepEqual(
    {
      sm: { width: HUD_SCALE_SPECS.sm.width, height: HUD_SCALE_SPECS.sm.height },
      md: { width: HUD_SCALE_SPECS.md.width, height: HUD_SCALE_SPECS.md.height },
      lg: { width: HUD_SCALE_SPECS.lg.width, height: HUD_SCALE_SPECS.lg.height },
    },
    {
      sm: { width: 500, height: 248 },
      md: { width: 580, height: 280 },
      lg: { width: 660, height: 316 },
    },
  );
  const leakPreview = buildHudDemoPreview('leak_r8', 'md');
  assert.ok(leakPreview);
  const parsed = readBattleReport(leakPreview.previewState.report);
  const hudLeak = buildHudLeakData({
    parsed,
    leakCumulative: true,
    leakSelectedRound: 8,
    soloMode: false,
    selfSeat: 1,
  });
  assert.ok(hudLeak.totalEscaped >= 18);
  const s1 = hudLeak.cards.find(c => c.seat === 1)!;
  assert.ok(s1.leaked >= 6 && s1.escaped >= 6 && s1.covered === 0);
  // Seat 1 in leak_r8 injects 8 active_bonds (max 999 stacks) -> HUD shows top 3 + hiddenCount 5
  assert.equal(s1.bonds.shown.length, 3);
  assert.equal(s1.bonds.hiddenCount, 5);
  assert.deepEqual(
    s1.bonds.shown.map(b => [b.name, b.count, b.tierTone]),
    [
      ['奥术', 999, 'max'],
      ['精准', 245, 'high'],
      ['乌萨斯', 128, 'high'],
    ],
  );
  // Seat 2 keeps empty squad so static reference + smart-quote normalization remain covered
  assert.equal(hudLeak.cards.find(c => c.seat === 2)?.bonds.shown.some(b => b.name === '奥术' && b.count >= 2 && b.active), true);
  assert.equal(hudLeak.cards.find(c => c.seat === 3)?.bonds.shown.some(b => b.name === '乌萨斯' && b.count === 3 && b.active), true);

  const stripHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, { report: parsed, focusSeat: 1 }));
  assert.doesNotMatch(stripHtml, /零逃/);
  assert.match(stripHtml, /逃 ≈18/); // 三路来自跳过协防扣血估算，不能显示为确定值。
  assert.match(stripHtml, /data-tier="max"[^>]*>奥术999/);
  assert.match(stripHtml, /data-tier="high"[^>]*>精准245/);
  assert.match(stripHtml, /data-tier="high"[^>]*>乌萨斯128/);
  assert.match(stripHtml, /炎6/);

  const compactStripHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, { report: parsed, focusSeat: 1, compact: true }));
  assert.match(compactStripHtml, /奥术999/);
  assert.match(compactStripHtml, /\+4/);
});

test('readSeatLineups and computeSeatCovenants handle active_bonds up to 999 stacks, 8 bonds sorting, and tierTone', () => {
  const lineups = readSeatLineups({
    1: {
      round: 12,
      shop_level: 6,
      piece_count: 8,
      deployed_count: 8,
      active_bonds: [
        { bond_id: 'yanShip', stacks: 6, active: true },
        { bond_id: 'arcaneShip', stacks: 1500, active: true }, // clamps to 999
        { bond_id: 'preciShip', stacks: 245, active: true },
        { bond_id: 'ursusShip', stacks: 128, active: true },
        { bond_id: 'kjeragShip', stacks: 64, active: true },
        { bond_id: 'lethaniaShip', stacks: 32, active: true },
        { bond_id: 'visiShip', stacks: 18, active: true },
        { bond_id: 'swiftShip', stacks: 12, active: true },
        { bond_id: 'raidShip', stacks: -3, active: false }, // negative clamps to 0 and is omitted
      ],
    },
  });

  const s1 = lineups[1];
  assert.ok(s1.activeBonds);
  assert.equal(s1.activeBonds.find(b => b.bondId === 'arcaneShip')?.stacks, 999);
  assert.equal(s1.activeBonds.find(b => b.bondId === 'raidShip')?.stacks, 0);

  const computed = computeSeatCovenants(s1, null);
  assert.equal(computed.length, 8);
  assert.equal(computed[0].name, '奥术');
  assert.equal(computed[0].count, 999);
  assert.equal(computed[0].tierTone, 'max');
  assert.equal(computed[1].name, '精准');
  assert.equal(computed[1].count, 245);
  assert.equal(computed[1].tierTone, 'high');
  assert.equal(computed[2].name, '乌萨斯');
  assert.equal(computed[2].count, 128);
  assert.equal(computed[2].tierTone, 'high');
  assert.equal(computed[3].tierTone, 'normal');

  // Verify clamping even when activeBonds is constructed directly without readSeatLineups
  const directClamped = computeSeatCovenants({
    ...s1,
    activeBonds: [
      { bondId: 'arcaneShip', stacks: 2048, active: true },
      { bondId: 'sargonShip', stacks: 500, active: true },
      { bondId: 'egirShip', stacks: 100, active: true },
      { bondId: 'preciShip', stacks: 99, active: true },
      { bondId: 'soloShip', stacks: 2, active: false },
    ],
  });
  assert.equal(directClamped[0].count, 999);
  assert.equal(directClamped[0].tierTone, 'max');
  assert.equal(directClamped[1].tierTone, 'max');
  assert.equal(directClamped[2].tierTone, 'high');
  assert.equal(directClamped[3].tierTone, 'normal');
  assert.equal(directClamped[4].active, false);

  const wide8 = visibleSeatCovenants(s1, null, 8);
  assert.equal(wide8.shown.length, 8);
  assert.equal(wide8.hiddenCount, 0);

  const hud3 = visibleSeatCovenants(s1, null, 3);
  assert.equal(hud3.shown.length, 3);
  assert.equal(hud3.hiddenCount, 5);
  assert.equal(hud3.all.length, 8);

  // Verify 7B server-decoded active_bonds with stacks (252/159/138) + 0-stack active covenant (绝技 opCount=6) + inactive (精准)
  const r13Lineups = readSeatLineups({
    1: {
      round: 13,
      shop_level: 2,
      active_bonds: [
        { bond_id: 'indomShip', stacks: 252, count: 3, active: true },
        { bond_id: 'miraShip', stacks: 159, count: 2, active: true },
        { bond_id: 'skillfulShip', stacks: 138, count: 2, active: true },
        { bond_id: 'suntShip', stacks: 0, count: 6, active: true },
        { bond_id: 'preciShip', stacks: 0, count: 1, active: false },
      ],
    },
  });
  const r13Vis = visibleSeatCovenants(r13Lineups[1], null, 3);
  assert.deepEqual(
    r13Vis.shown.map(b => [b.name, b.count, b.active, b.tierTone]),
    [
      ['不屈', 252, true, 'high'],
      ['奇迹', 159, true, 'high'],
      ['灵巧', 138, true, 'high'],
    ],
  );
  assert.equal(r13Vis.hiddenCount, 1);
  assert.deepEqual(
    r13Vis.all.map(b => [b.name, b.count, b.active]),
    [
      ['不屈', 252, true],
      ['奇迹', 159, true],
      ['灵巧', 138, true],
      ['绝技', 6, true],
    ],
  );
});

test('R14 HUD Boss ranking merges bossOfficial/bossPercent alongside partial bossDamage without dropping #3', () => {
  const bossPreview = buildHudDemoPreview('boss_r14', 'md');
  assert.ok(bossPreview);
  const parsed = readBattleReport(bossPreview.previewState.report);
  const bossRound = parsed.rounds.find(r => r.number === 14);
  const data = buildHudBossTeamData({
    parsed,
    bossRound,
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: 40,
    soloMode: false,
    selfSeat: 1,
  });
  const seat3Row = data.rows.find(r => r.seat === 3)!;
  assert.equal(seat3Row.damage, 4410000);
  assert.equal(seat3Row.rank, 3);
  assert.ok(seat3Row.sharePct > 19);
});

test('SeatLineupsStrip shows 持有 X 枚 when bench is empty and 在场 X / 整备 Y when bench is populated', () => {
  const noBenchReport = readBattleReport({
    capture: { match: 9, round: 8, self: 1 },
    players: { 1: '测试席1' },
    battle_config: { mode_id: 'mode_multi_hard' },
    rounds: { 8: { phase: 'prep', self_leaks: 0 } },
    lineups: {
      1: {
        round: 8,
        shop_level: 5,
        piece_count: 9,
        deployed_count: 9,
        deployed: Array.from({ length: 9 }, (_, i) => ({
          inst_id: i + 1, chess_id: '', char_id: `char_${i}`, name: `干员${i}`, tier: 4, is_golden: false,
        })),
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [],
      },
    },
  });
  const noBenchHtml = renderToStaticMarkup(createElement(SeatLineupsStrip, {
    report: noBenchReport,
    lineups: noBenchReport.lineups,
    solo: false,
  }));
  assert.match(noBenchHtml, /持有 9 枚/);
  assert.doesNotMatch(noBenchHtml, /在场 9\/9/);

  const withBenchReport = readBattleReport({
    capture: { match: 10, round: 9, self: 1 },
    players: { 1: '测试席1' },
    battle_config: { mode_id: 'mode_multi_hard' },
    rounds: { 9: { phase: 'prep', self_leaks: 0 } },
    lineups: {
      1: {
        round: 9,
        shop_level: 5,
        piece_count: 9,
        deployed_count: 7,
        deployed: Array.from({ length: 7 }, (_, i) => ({
          inst_id: i + 1, chess_id: '', char_id: `char_${i}`, name: `干员${i}`, tier: 4, is_golden: false,
        })),
        bench: Array.from({ length: 2 }, (_, i) => ({
          inst_id: 20 + i, chess_id: '', char_id: `bench_${i}`, name: `整备${i}`, tier: 3, is_golden: false,
        })),
        equips: [],
        shop_goods: [],
        squad: [],
      },
    },
  });
  const withBenchHtml = renderToStaticMarkup(createElement(SeatLineupsStrip, {
    report: withBenchReport,
    lineups: withBenchReport.lineups,
    solo: false,
  }));
  assert.match(withBenchHtml, /在场 7 \/ 整备 2/);
});

test('R4 regression: unattached transfer equips never inflate active covenants and attached equip deduplicates by unit', () => {
  const pool = readDeckPool({
    mode_id: 'mode_multi_hard',
    is_single: false,
    operators: [
      { char_id: 'char_237_gravel', name: '砾', tier: 2, bonds: ['kazimierzShip', 'indomShip'], total_copies: 14, taken_total: 1, remaining: 13 },
      { char_id: 'char_1027_greyy2', name: '承曦格雷伊', tier: 2, bonds: ['preciShip', 'skillfulShip'], total_copies: 14, taken_total: 1, remaining: 13 },
      { char_id: 'char_4165_ctrail', name: '云迹', tier: 2, bonds: ['skillfulShip', 'miraShip'], total_copies: 14, taken_total: 1, remaining: 13 },
      { char_id: 'char_4166_varkis', name: '摆渡人', tier: 1, bonds: ['steadShip', 'indomShip'], total_copies: 12, taken_total: 1, remaining: 11 },
    ],
    equips: [
      { trap_id: 'trap_1063_acarm063', chess_id: 'chess_item_3_02_e_a', name: '精准狙击镜', tier: 3, item_type: 'EQUIP', give_bond_id: 'preciShip', taken_total: 1 },
    ],
  });
  assert.ok(pool);

  const basePieces = [
    { inst_id: 11, chess_id: 'chess_char_2_06_a', char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false, equip_ids: [] as number[] },
    { inst_id: 12, chess_id: 'chess_char_2_14_a', char_id: 'char_1027_greyy2', name: '承曦格雷伊', tier: 2, is_golden: false, equip_ids: [] as number[] },
    { inst_id: 13, chess_id: 'chess_char_2_11_a', char_id: 'char_4165_ctrail', name: '云迹', tier: 2, is_golden: false, equip_ids: [] as number[] },
    { inst_id: 14, chess_id: 'chess_char_1_10_a', char_id: 'char_4166_varkis', name: '摆渡人', tier: 1, is_golden: false, equip_ids: [] as number[] },
  ];
  const looseEquip = [
    { inst_id: 901, identifier: 327, chess_id: 'chess_item_3_02_e_a', trap_id: 'trap_1063_acarm063', name: '精准狙击镜', tier: 3, is_golden: false, item_type: 'EQUIP' },
  ];

  // 1) Loose unattached 精准狙击镜 on ground -> ONLY 不屈2 & 灵巧2 active; 精准 stays 1 (inactive) and excluded from HUD
  const unequippedLineup = readSeatLineups({
    1: { round: 4, shop_level: 3, piece_count: 4, deployed_count: 4, deployed: basePieces, bench: [], equips: looseEquip, shop_goods: [], squad: [] },
  })[1];
  assert.deepEqual(unequippedLineup.deployed[0].equipIds, []);
  const unequippedCovs = computeSeatCovenants(unequippedLineup, pool);
  assert.equal(unequippedCovs.find(b => b.name === '不屈')?.active, true);
  assert.equal(unequippedCovs.find(b => b.name === '灵巧')?.active, true);
  assert.equal(unequippedCovs.find(b => b.name === '精准')?.count, 1);
  assert.equal(unequippedCovs.find(b => b.name === '精准')?.active, false);
  const unequippedVisible = visibleSeatCovenants(unequippedLineup, pool, 8);
  assert.deepEqual(unequippedVisible.all.map(b => b.name), ['不屈', '灵巧']);

  // 2) Attach 精准狙击镜 to 砾 -> 精准 reaches 2 (active)
  const onGravelLineup = readSeatLineups({
    1: {
      round: 4,
      shop_level: 3,
      piece_count: 4,
      deployed_count: 4,
      deployed: basePieces.map(p => (p.inst_id === 11 ? { ...p, equip_ids: [901] } : p)),
      bench: [],
      equips: looseEquip,
      shop_goods: [],
      squad: [],
    },
  })[1];
  const onGravelCovs = computeSeatCovenants(onGravelLineup, pool);
  assert.equal(onGravelCovs.find(b => b.name === '精准')?.count, 2);
  assert.equal(onGravelCovs.find(b => b.name === '精准')?.active, true);
  assert.ok(visibleSeatCovenants(onGravelLineup, pool, 8).all.some(b => b.name === '精准' && b.active));

  // 3) Attach 精准狙击镜 to 承曦格雷伊 (already 精准) -> set union keeps 精准 at 1 (inactive)
  const onGreyyLineup = readSeatLineups({
    1: {
      round: 4,
      shop_level: 3,
      piece_count: 4,
      deployed_count: 4,
      deployed: basePieces.map(p => (p.inst_id === 12 ? { ...p, equip_ids: [901] } : p)),
      bench: [],
      equips: looseEquip,
      shop_goods: [],
      squad: [],
    },
  })[1];
  const onGreyyCovs = computeSeatCovenants(onGreyyLineup, pool);
  assert.equal(onGreyyCovs.find(b => b.name === '精准')?.count, 1);
  assert.equal(onGreyyCovs.find(b => b.name === '精准')?.active, false);
  assert.deepEqual(visibleSeatCovenants(onGreyyLineup, pool, 8).all.map(b => b.name), ['不屈', '灵巧']);
});

test('official thresholds (炎=3, 投资人=3, 调和=1/+1 core, 独行=1), bench activatable covenants, and HUD active-only filter', () => {
  const pool = readDeckPool({
    mode_id: 'mode_multi_hard',
    is_single: false,
    operators: [
      { char_id: 'char_yan_1', name: '炎一', tier: 2, bonds: ['yanShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_yan_2', name: '炎二', tier: 3, bonds: ['yanShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_yan_3', name: '炎三', tier: 4, bonds: ['yanShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_inv_1', name: '投一', tier: 2, bonds: ['investShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_inv_2', name: '投二', tier: 3, bonds: ['investShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_inv_3', name: '投三', tier: 4, bonds: ['investShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_kaz_1', name: '卡西一', tier: 2, bonds: ['kazimierzShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_kaz_2', name: '卡西二', tier: 4, bonds: ['kazimierzShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_mani', name: '盟约·辅助干员', tier: 4, bonds: ['maniShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_vis_1', name: '远一', tier: 2, bonds: ['visiShip', 'indomShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_vis_2', name: '远二', tier: 3, bonds: ['visiShip', 'indomShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_mira_1', name: '奇一', tier: 2, bonds: ['miraShip', 'skillfulShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_mira_2', name: '奇二', tier: 3, bonds: ['miraShip', 'skillfulShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_solo_1', name: '独一', tier: 3, bonds: ['soloShip'], total_copies: 10, taken_total: 1, remaining: 9 },
      { char_id: 'char_solo_2', name: '独二', tier: 4, bonds: ['soloShip'], total_copies: 10, taken_total: 1, remaining: 9 },
    ],
    equips: [],
  });
  assert.ok(pool);

  // 1) 炎=2 (inactive, hidden from HUD), 投资人=2 (inactive, hidden from HUD)
  const twoEach = readSeatLineups({
    1: {
      round: 5,
      shop_level: 3,
      piece_count: 4,
      deployed_count: 4,
      deployed: [
        { inst_id: 1, chess_id: '', char_id: 'char_yan_1', name: '炎一', tier: 2, is_golden: false, equip_ids: [] },
        { inst_id: 2, chess_id: '', char_id: 'char_yan_2', name: '炎二', tier: 3, is_golden: false, equip_ids: [] },
        { inst_id: 3, chess_id: '', char_id: 'char_inv_1', name: '投一', tier: 2, is_golden: false, equip_ids: [] },
        { inst_id: 4, chess_id: '', char_id: 'char_inv_2', name: '投二', tier: 3, is_golden: false, equip_ids: [] },
      ],
      bench: [],
      equips: [],
      shop_goods: [],
      squad: [],
    },
  })[1];
  const twoCovs = computeSeatCovenants(twoEach, pool);
  assert.equal(twoCovs.find(b => b.name === '炎')?.threshold, 3);
  assert.equal(twoCovs.find(b => b.name === '炎')?.active, false);
  assert.equal(twoCovs.find(b => b.name === '投资人')?.threshold, 3);
  assert.equal(twoCovs.find(b => b.name === '投资人')?.active, false);
  assert.deepEqual(visibleSeatCovenants(twoEach, pool, 8).all, []);

  // 2) 炎=3 & 投资人=3 (via bench 投三!) & 调和=1 boosting 2-unit 卡西米尔 -> 3 (active!) & 独行=2 (inactive!)
  const mixed = readSeatLineups({
    1: {
      round: 8,
      shop_level: 5,
      piece_count: 11,
      deployed_count: 7,
      deployed: [
        { inst_id: 1, chess_id: '', char_id: 'char_yan_1', name: '炎一', tier: 2, is_golden: false, equip_ids: [] },
        { inst_id: 2, chess_id: '', char_id: 'char_yan_2', name: '炎二', tier: 3, is_golden: false, equip_ids: [] },
        { inst_id: 3, chess_id: '', char_id: 'char_yan_3', name: '炎三', tier: 4, is_golden: false, equip_ids: [] },
        { inst_id: 4, chess_id: '', char_id: 'char_kaz_1', name: '卡西一', tier: 2, is_golden: false, equip_ids: [] },
        { inst_id: 5, chess_id: '', char_id: 'char_kaz_2', name: '卡西二', tier: 4, is_golden: false, equip_ids: [] },
        { inst_id: 6, chess_id: '', char_id: 'char_mani', name: '盟约·辅助干员', tier: 4, is_golden: false, equip_ids: [] },
        { inst_id: 7, chess_id: '', char_id: 'char_vis_1', name: '远一', tier: 2, is_golden: false, equip_ids: [] },
        { inst_id: 8, chess_id: '', char_id: 'char_mira_1', name: '奇一', tier: 2, is_golden: false, equip_ids: [] },
        { inst_id: 9, chess_id: '', char_id: 'char_inv_1', name: '投一', tier: 2, is_golden: false, equip_ids: [] },
        { inst_id: 10, chess_id: '', char_id: 'char_solo_1', name: '独一', tier: 3, is_golden: false, equip_ids: [] },
        { inst_id: 11, chess_id: '', char_id: 'char_solo_2', name: '独二', tier: 4, is_golden: false, equip_ids: [] },
      ],
      bench: [
        { inst_id: 21, chess_id: '', char_id: 'char_vis_1', name: '远一', tier: 2, is_golden: false, equip_ids: [] }, // dup of deployed -> deduped!
        { inst_id: 22, chess_id: '', char_id: 'char_vis_2', name: '远二', tier: 3, is_golden: false, equip_ids: [] }, // bench 远见 +1 -> 远见2, 不屈 stays 1
        { inst_id: 23, chess_id: '', char_id: 'char_mira_2', name: '奇二', tier: 3, is_golden: false, equip_ids: [] }, // bench 奇迹 +1 -> 奇迹2, 灵巧 stays 1
        { inst_id: 24, chess_id: '', char_id: 'char_inv_2', name: '投二', tier: 3, is_golden: false, equip_ids: [] },
        { inst_id: 25, chess_id: '', char_id: 'char_inv_3', name: '投三', tier: 4, is_golden: false, equip_ids: [] }, // bench 投资人 +2 -> 投资人3
      ],
      equips: [],
      shop_goods: [],
      squad: [],
    },
  })[1];
  const mixedCovs = computeSeatCovenants(mixed, pool);
  assert.equal(mixedCovs.find(b => b.name === '调和')?.count, 1);
  assert.equal(mixedCovs.find(b => b.name === '调和')?.active, true);
  assert.equal(mixedCovs.find(b => b.name === '卡西米尔')?.count, 3);
  assert.equal(mixedCovs.find(b => b.name === '卡西米尔')?.active, true);
  assert.equal(mixedCovs.find(b => b.name === '炎')?.count, 4); // 3 deployed + 1 from 调和
  assert.equal(mixedCovs.find(b => b.name === '炎')?.active, true);
  assert.equal(mixedCovs.find(b => b.name === '萨尔贡'), undefined); // 0 on field stays 0
  assert.equal(mixedCovs.find(b => b.name === '投资人')?.count, 3);
  assert.equal(mixedCovs.find(b => b.name === '投资人')?.active, true);
  assert.equal(mixedCovs.find(b => b.name === '远见')?.count, 2);
  assert.equal(mixedCovs.find(b => b.name === '远见')?.active, true);
  assert.equal(mixedCovs.find(b => b.name === '奇迹')?.count, 2);
  assert.equal(mixedCovs.find(b => b.name === '奇迹')?.active, true);
  assert.equal(mixedCovs.find(b => b.name === '不屈')?.count, 1); // bench 远二's 不屈 NOT counted!
  assert.equal(mixedCovs.find(b => b.name === '灵巧')?.count, 1); // bench 奇二's 灵巧 NOT counted!
  assert.equal(mixedCovs.find(b => b.name === '独行')?.count, 2);
  assert.equal(mixedCovs.find(b => b.name === '独行')?.active, false);

  const visibleNames = new Set(visibleSeatCovenants(mixed, pool, 10).all.map(b => b.name));
  assert.equal(visibleNames.has('调和'), true);
  assert.equal(visibleNames.has('卡西米尔'), true);
  assert.equal(visibleNames.has('投资人'), true);
  assert.equal(visibleNames.has('远见'), true);
  assert.equal(visibleNames.has('奇迹'), true);
  assert.equal(visibleNames.has('独行'), false);
  assert.equal(visibleNames.has('不屈'), false);
});

test('readSeatLineups parses PieceUnit position/posMeta, EquipUnit position, enriched ShopGood, and lineup refresh metadata', () => {
  const lineups = readSeatLineups({
    1: {
      round: 5,
      shop_level: 4,
      refresh_seq: 7,
      goods_type: 2,
      special_refresh: 1,
      skill_id: 'aceffect_band_22',
      strategist: '阿米娅·众志合一',
      piece_count: 3,
      deployed_count: 1,
      deployed: [
        {
          inst_id: 1001,
          identifier: 4,
          chess_id: 'chess_char_4_01_a',
          char_id: 'char_4046_ebnhlz',
          name: '黑键',
          tier: 4,
          is_golden: false,
          equip_ids: [8001],
          position: 12,
          pos_meta: [2, 5],
        },
      ],
      bench: [
        {
          inst_id: 1002,
          identifier: 2,
          chess_id: 'chess_char_3_01_a',
          char_id: 'char_4047_pianst',
          name: '车尔尼',
          tier: 3,
          is_golden: false,
          position: -1,
          pos_meta: [0, 1],
        },
        {
          inst_id: 1003,
          chess_id: 'chess_char_1_01_a',
          char_id: 'char_1001',
          name: '老壳干员',
          tier: 1,
          is_golden: false,
        },
      ],
      equips: [
        {
          inst_id: 8001,
          identifier: 347,
          chess_id: 'chess_item_3_01_e_a',
          trap_id: 'trap_1121_acarm121',
          name: '叙拉古正装',
          tier: 3,
          is_golden: false,
          item_type: 'EQUIP',
          give_bond_id: 'siracusaShip',
          position: 7,
        },
      ],
      shop_goods: [
        {
          kind: 'operator',
          slot: 0,
          price: 4,
          frozen: true,
          identifier: 4,
          chess_id: 'chess_char_4_01_a',
          is_golden: false,
          char_id: 'char_4046_ebnhlz',
          name: '黑键',
          tier: 4,
        },
        {
          kind: 'equip',
          slot: 1,
          price: 3,
          frozen: false,
          identifier: 347,
          is_golden: false,
          trap_id: 'trap_1121_acarm121',
          chess_id: 'chess_item_3_01_e_a',
          name: '叙拉古正装',
          tier: 3,
          item_type: 'EQUIP',
          give_bond_id: 'siracusaShip',
        },
      ],
      squad: [],
    },
    2: {
      round: 5,
      shop_level: 3,
      refresh_seq: 0,
      goods_type: 0,
      special_refresh: 0,
      deployed: [],
      bench: [],
      equips: [],
      shop_goods: [],
      squad: [],
    },
  });

  const s1 = lineups[1];
  assert.equal(s1.refreshSeq, 7);
  assert.equal(s1.goodsType, 2);
  assert.equal(s1.specialRefresh, 1);
  assert.equal(s1.deployed[0].position, 12);
  assert.deepEqual(s1.deployed[0].posMeta, [2, 5]);
  assert.equal(s1.bench[0].position, -1);
  assert.deepEqual(s1.bench[0].posMeta, [0, 1]);
  assert.equal(s1.bench[1].position, undefined);
  assert.equal(s1.bench[1].posMeta, undefined);
  assert.equal(s1.equips[0].position, 7);
  assert.equal(s1.shopGoods[0].identifier, 4);
  assert.equal(s1.shopGoods[0].chessId, 'chess_char_4_01_a');
  assert.equal(s1.shopGoods[0].isGolden, false);
  assert.equal(s1.shopGoods[1].identifier, 347);
  assert.equal(s1.shopGoods[1].isGolden, false);
  assert.equal(s1.shopGoods[1].giveBondId, 'siracusaShip');
  assert.equal(s1.shopGoods[1].itemType, 'EQUIP');

  const s2 = lineups[2];
  assert.equal(s2.refreshSeq, 0);
  assert.equal(s2.goodsType, 0);
  assert.equal(s2.specialRefresh, 0);
});

test('mergeProtocolBossOperatorRows and readCombatTelemetry exclude attacker=-1 / __env__ while buildHudBossTeamData preserves 100% of 4-seat totals', () => {
  const rows = mergeProtocolBossOperatorRows({
    officialHits: [
      { seat: 2, identifier: 226, charId: 'char_4055_bgsnow', operatorName: '鸿雪', damage: 4100000 },
      { seat: 3, identifier: 298, charId: 'char_1050_chen3', operatorName: '赤刃明霄陈', damage: 5000000 },
    ],
    uplinkHits: [
      // Seat 2 (local): real 鸿雪 + local attacker=-1 burn/strategy chunk
      { seat: 2, identifier: 501, charId: 'char_4055_bgsnow', operatorName: '鸿雪', damage: 4100000 },
      { seat: 2, identifier: -1, charId: '__env__', operatorName: '灼燃/策略效果', damage: 300000 },
      { seat: 2, identifier: -1, damage: 148000 },
      // Seat 3: unresolved placeholder (#712) matching sole official card, distinct named op, plus remote synced attacker=-1 total
      { seat: 3, identifier: 712, operatorName: '干员 #712', damage: 5050000 },
      { seat: 3, identifier: 713, operatorName: '玛恩纳', damage: 900000 },
      { seat: 3, identifier: -1, charId: '__env__', operatorName: '非单卡/同步伤害', damage: 1992000 },
      // Seat 4 (remote sub-room): whole-team synced Boss HP deduction via attacker=-1
      { seat: 4, identifier: -1, charId: '__env__', operatorName: '灼燃/策略效果', damage: 610000 },
    ],
    bossHp: 15000000,
    normalizeName: raw => raw.replace(/[“”"]/g, ''),
    resolveOwner: seat => `${seat}号`,
    selfSeat: 2,
  });

  // Single-operator list must NEVER contain __env__ / identifier < 0 / 灼燃/策略效果 / 非单卡/同步伤害
  assert.equal(rows.some(r => r.identifier < 0 || r.charId === '__env__' || r.name === '灼燃/策略效果' || r.name === '非单卡/同步伤害'), false);
  const seat3Ops = rows.filter(r => r.seat === 3);
  assert.deepEqual(
    seat3Ops.map(r => [r.name, r.damage]),
    [
      ['赤刃明霄陈', 5050000],
      ['玛恩纳', 900000],
    ],
  );

  // readCombatTelemetry must also strip __env__ / env-named pseudo-operators
  const tele = readCombatTelemetry({
    scope: 'coop_boss',
    coverage: 'protocol',
    operators: [
      { char_id: '__env__', name: '灼燃/策略效果', seat: 4, total_damage: 1992000, share_ratio: 0.6 },
      { char_id: 'slot_neg', name: '非单卡/同步伤害', seat: 3, total_damage: 610000, share_ratio: 0.2 },
      { char_id: 'char_4055_bgsnow', name: '鸿雪', seat: 2, total_damage: 4100000, share_ratio: 0.2 },
    ],
  });
  assert.ok(tele);
  assert.deepEqual(tele.operators.map(o => o.charId), ['char_4055_bgsnow']);
});

test('CompactOperatorBadge falls back to season catalog avatar via charId and BossDamage polishes env/wording/pre-boss states', () => {
  // 1. CompactOperatorBadge resolves avatar via charId when display name alone is unrecognized
  const badgeHtml = renderToStaticMarkup(
    createElement(CompactOperatorBadge, {
      name: '未译名测试干员',
      charId: 'char_4055_bgsnow',
      size: 20,
    }),
  );
  assert.match(badgeHtml, /<img\b/);
  assert.match(badgeHtml, /avatars\//);

  // __env__ never attempts to render a bogus operator avatar
  const envBadgeHtml = renderToStaticMarkup(
    createElement(CompactOperatorBadge, {
      name: '场地/策略伤害',
      charId: '__env__',
      size: 20,
    }),
  );
  assert.doesNotMatch(envBadgeHtml, /<img\b/);

  // 2. BossDamage hides missing-downlink warning before Boss rounds and avoids Ctrl+Shift+F9 / protocol jargon
  const preBossReport = readBattleReport({
    match: 901,
    battle_config: { mode_id: 'mode_multi_hard' },
    self_player: 2,
    capture: { has_downlink: false },
    players: { 1: { name: 'P1' }, 2: { name: 'P2' }, 3: { name: 'P3' }, 4: { name: 'P4' } },
    rounds: {
      '3': { duration_s: 30, seats: { 1: { leaked: 0 }, 2: { leaked: 0 }, 3: { leaked: 0 }, 4: { leaked: 0 } } },
    },
    spawn_plan: [],
  });
  const preBossHtml = renderToStaticMarkup(
    createElement(BossDamage, {
      report: preBossReport,
      seat: 2,
      number: 7,
      onRound: () => {},
      reference: null,
      onPreview: () => {},
    }),
  );
  assert.doesNotMatch(preBossHtml, /未检测到 Npcap 下行|Ctrl\+Shift\+F9|未取得服务端下行场景|本端上报口径/);

  // 3. BossDamage labels self vs remote attacker=-1 distinctly in raw breakdown while keeping 100% 4-seat totals
  const bossReport = readBattleReport({
    match: 902,
    battle_config: { mode_id: 'mode_multi_hard' },
    self_player: 2,
    capture: { has_downlink: false },
    players: { 1: { name: 'P1' }, 2: { name: 'P2' }, 3: { name: 'P3' }, 4: { name: 'P4' } },
    rounds: {
      '7': {
        duration_s: 45,
        boss_hp: 5000000,
        boss_uplink: { 2: 1237000, 3: 1992000, 4: 610000 },
        boss_uplink_rows: [
          { player: 2, attacker: 501, char_id: 'char_4055_bgsnow', operator_name: '鸿雪', damage: 1000000 },
          { player: 2, attacker: -1, char_id: '__env__', operator_name: '非单卡/同步伤害', damage: 237000 },
          { player: 3, attacker: -1, char_id: '__env__', operator_name: '非单卡/同步伤害', damage: 1992000 },
          { player: 4, attacker: -1, char_id: '__env__', operator_name: '灼燃/策略效果', damage: 610000 },
        ],
        seats: { 1: { leaked: 0 }, 2: { leaked: 0 }, 3: { leaked: 0 }, 4: { leaked: 0 } },
      },
    },
    spawn_plan: [],
  });
  const bossHtml = renderToStaticMarkup(
    createElement(BossDamage, {
      report: bossReport,
      seat: 2,
      number: 7,
      onRound: () => {},
      reference: null,
      onPreview: () => {},
    }),
  );
  assert.match(bossHtml, /实时统计/);
  assert.match(bossHtml, /暂未收到房间结算数据/);
  assert.match(bossHtml, /场地\/策略伤害/);
  assert.match(bossHtml, /分场同步总伤/);
  assert.match(bossHtml, /199\.2万/);
  assert.match(bossHtml, /123\.7万/);
  assert.doesNotMatch(bossHtml, /Ctrl\+Shift\+F9|未取得服务端下行场景|本端上报口径/);

  // 4. BattleReportTelemetry uses DarkSelectMenu with zero native <select>
  const soloReport = readBattleReport(demoReport('solo_dps'));
  const teleHtml = renderToStaticMarkup(
    createElement(BattleReportTelemetry, { report: soloReport }),
  );
  assert.doesNotMatch(teleHtml, /<select[\s>]/);
});

const assetHook = `export async function load(url, context, nextLoad) {
  const path = url.split('?')[0];
  if (path.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {};' };
  if (path.endsWith('.webp')) return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(path) };
  return nextLoad(url, context);
}`;
register(`data:text/javascript;base64,${Buffer.from(assetHook).toString('base64')}`, import.meta.url);

test('R3-Fix-1: LiteCockpit Boss lowerBound, BossContributionDonut spacing, long-name filter bar, Npcap done copy, and HUD leak contrast/bars', async () => {
  const { LiteCockpitView } = await import('./LiteCockpitView');
  const { default: HudStripApp } = await import('./HudStripApp');

  // 1. R3A-P0-1: LiteCockpitView completes missing/zero seat bossDamage from bossOfficial & bossPercent*bossHp
  const cockpitReport = readBattleReport({
    capture: { match: 701, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
    players: { 1: '测试博士', 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 20_225_000,
        boss_damage: { 1: 8_588_000, 2: 5_000_000, 3: 0, 4: 4_060_000 },
        boss_percent: { 1: 42, 2: 25, 3: 12, 4: 20 },
        boss_official: [
          { player: 1, identifier: 101, operator_name: '维什戴尔', damage: 6_120_000 },
          { player: 3, identifier: 102, operator_name: '锏', damage: 1_430_000 },
        ],
      },
    },
  });
  const cockpitHtml = renderToStaticMarkup(
    createElement(LiteCockpitView, {
      report: cockpitReport,
      seat: 1,
      live: true,
      status: 'listening',
      history: [],
      onSelectRecord: () => {},
      onSelectSeat: () => {},
      onJumpTab: () => {},
    }),
  );
  assert.match(cockpitHtml, /<em class="lite-boss-name">三号队员<\/em>\s*<b>≥242\.7万<\/b>/);
  assert.doesNotMatch(cockpitHtml, /<em class="lite-boss-name">三号队员<\/em>\s*<b>0<\/b>/);
  assert.match(cockpitHtml, /锏/);
  assert.match(cockpitHtml, /143万/);

  // 2. R3A-P1-2: BossContributionDonut expands radius (r=47, stroke-width=9) and scales fontSize for 2,007.5万
  const donutHtml = renderToStaticMarkup(
    createElement(BossDamage, {
      report: cockpitReport,
      seat: 1,
      number: 14,
      onRound: () => {},
      reference: null,
      onPreview: () => {},
    }),
  );
  assert.match(donutHtml, /class="d-boss-donut-svg"[^>]*>.*?r="47"[^>]*stroke-width="9"/);
  assert.match(donutHtml, /font-size="11\.5"[^>]*>2,007\.5万<\/text>/);

  // 3. R3A-P1-10: BattleReportTelemetry prevents vertical wrapping of 全队 with 35+ char nicknames
  const longNameReport = readBattleReport({
    capture: { match: 702, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: {
      1: '三十八个字符超级无敌战术指挥官一号玩家极限长度测试专用名称验证',
      2: '三十八个字符超级无敌战术指挥官二号玩家极限长度测试专用名称验证',
    },
    rounds: { 14: { phase: 'boss' } },
    telemetry: {
      scope: 'coop_boss',
      coverage: 'protocol',
      logic_seconds: 60,
      operators: [
        { char_id: 'char_a', name: '维什戴尔', seat: 1, on_field: true, total_damage: 2_000_000, active_dps: 85_000, share_ratio: 0.6 },
        { char_id: 'char_b', name: '黑键', seat: 2, on_field: true, total_damage: 1_300_000, active_dps: 21_667, share_ratio: 0.4 },
      ],
      rounds: {},
    },
  });
  const longFilterHtml = renderToStaticMarkup(
    createElement(BattleReportTelemetry, { report: longNameReport }),
  );
  assert.match(longFilterHtml, /aria-pressed="true"[^>]*style="white-space:nowrap;flex-shrink:0"[^>]*>全队<\/button>/);
  assert.match(longFilterHtml, /max-width:148px;overflow:hidden;text-overflow:ellipsis/);
  assert.match(longFilterHtml, /8\.5万\/s/);

  // 4. 安装结果仅确认驱动存在，实际收包通道由当前采集进程报告。
  const mockApi = {
    getState: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    showDiagnostics: async () => {},
    setEnabled: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    installNpcap: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    openNpcapPage: async () => true,
    installNpcapLocal: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    recheckNpcap: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    onState: () => () => {},
  };
  const readyBannerHtml = renderToStaticMarkup(
    createElement(NpcapSetupBanner, {
      api: mockApi,
      npcapInstalled: true,
      installState: { status: 'installed' },
    }),
  );
  assert.match(readyBannerHtml, /已检测到 Npcap 驱动/);
  assert.doesNotMatch(readyBannerHtml, /通道已就绪|已自动切换/);
  assert.doesNotMatch(readyBannerHtml, /浏览器下 1\.80|本地安装包|默认安装高兼容版/);

  // 5. R3A-P1-9 & P2-7: HudStripApp leak alert badge uses dark ink (#0b0d11) on #ff7a00 in endfield theme and DPS rows omit full-height border-right
  const leakPreview = buildHudDemoPreview('leak_r8', 'md');
  assert.ok(leakPreview);
  const prevDoc = globalThis.document;
  try {
    (globalThis as Record<string, unknown>).document = { documentElement: { dataset: { theme: 'endfield' } } };
    const hudLeakHtml = renderToStaticMarkup(
      createElement(HudStripApp, { previewState: leakPreview.previewState, initialPage: 'leak', previewScale: 'md' }),
    );
    assert.match(hudLeakHtml, /background:#ff7a00;color:#0b0d11[^>]*>R1-08<\/span>/i);

    const bossPreview = buildHudDemoPreview('boss_r14', 'md');
    assert.ok(bossPreview);
    const hudBossHtml = renderToStaticMarkup(
      createElement(HudStripApp, { previewState: bossPreview.previewState, initialPage: 'dps', previewScale: 'md' }),
    );
    assert.doesNotMatch(hudBossHtml, /border-right:2px solid/i);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
  }
});

test('R4A-P1-3 / R4B-P1-6a / R4A-P0-2 / R4A-P1-6b / R4A-P1-5: WCAG contrast ink, trend SVG theme reactivity, HUD mini/DPS rendering, and compact xl seat-card CSS', async () => {
  // 1. R4A-P1-3: WCAG 2.1 contrastInkForHex returns dark ink (#080B14) on ursus bright green #22C55E and white (#FFFFFF) on deep fills
  assert.equal(contrastInkForHex('#22C55E'), '#080B14');
  assert.equal(contrastInkForHex('#22c55e'), '#080B14');
  assert.equal(contrastInkForHex('#FFE600'), '#080B14');
  assert.equal(contrastInkForHex('#00E5FF'), '#080B14');
  assert.equal(contrastInkForHex('#FFFFFF'), '#080B14');
  assert.equal(contrastInkForHex('#1E293B'), '#FFFFFF');
  assert.equal(contrastInkForHex('#0F172A'), '#FFFFFF');
  assert.equal(contrastInkForHex('#1D4ED8'), '#FFFFFF');
  assert.equal(contrastInkForHex('#7C3AED'), '#FFFFFF');
  assert.equal(contrastInkForHex('#B91C1C'), '#FFFFFF');
  assert.equal(contrastInkForHex('#000000'), '#FFFFFF');

  // 2. R4B-P1-6a: RoundMatrix trend SVG responds dynamically to document.documentElement.dataset.theme and MutationObserver
  const settledReport = readBattleReport(demoReport('settled'));
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  try {
    for (const themeId of ['ursus', 'protocol', 'endfield', 'closure'] as const) {
      (globalThis as Record<string, unknown>).document = {
        documentElement: { dataset: { theme: themeId } },
      };
      const palette = getThemeChartPalette(themeId);
      const htmlSelf = renderToStaticMarkup(
        createElement(RoundMatrix, {
          report: settledReport,
          seat: settledReport.self,
          live: false,
          onPreview: () => {},
        }),
      );
      const htmlSeat1 = renderToStaticMarkup(
        createElement(RoundMatrix, {
          report: settledReport,
          seat: 1,
          live: false,
          onPreview: () => {},
        }),
      );
      assert.ok(htmlSelf.includes(`fill="${palette.plotBg}"`), `RoundMatrix trend SVG should use ${themeId} plotBg ${palette.plotBg}`);
      assert.ok(htmlSelf.includes(`fill="${palette.crimson}"`), `RoundMatrix trend SVG should use ${themeId} crimson ${palette.crimson}`);
      assert.ok(htmlSelf.includes(`background:${palette.blue}`), `RoundMatrix trend legend should use ${themeId} blue ${palette.blue}`);
      assert.ok(htmlSeat1.includes(`fill="${palette.blue}"`), `RoundMatrix trend SVG help bars should use ${themeId} blue ${palette.blue}`);
      if (themeId !== 'closure') {
        assert.equal(htmlSelf.includes('fill="#090C28"'), false, `${themeId} trend SVG must not retain closure indigo plotBg`);
        assert.equal(htmlSelf.includes('fill="#FF2E93"'), false, `${themeId} trend SVG must not retain closure pink leak bar`);
        assert.equal(htmlSeat1.includes('fill="#1CF2FF"'), false, `${themeId} trend SVG must not retain closure cyan help bar`);
      }
    }

    // Verify observeDocumentTheme subscribes to data-theme via MutationObserver and updates live on attribute mutations
    const mockObs = {
      trigger: null as (() => void) | null,
      disconnected: false,
      filter: undefined as string[] | undefined,
    };
    const mockDataset: { theme?: string } = { theme: 'closure' };
    (globalThis as Record<string, unknown>).document = {
      documentElement: { dataset: mockDataset },
    };
    (globalThis as Record<string, unknown>).MutationObserver = class MockMutationObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe(_target: unknown, opts?: { attributeFilter?: string[] }) {
        mockObs.filter = opts?.attributeFilter;
        mockObs.trigger = this.cb;
      }
      disconnect() {
        mockObs.disconnected = true;
      }
    };
    const seenThemes: string[] = [];
    const unsubscribe = observeDocumentTheme(() => 'endfield', next => seenThemes.push(next));
    assert.deepEqual(mockObs.filter, ['data-theme']);
    mockDataset.theme = 'ursus';
    mockObs.trigger?.();
    mockDataset.theme = 'protocol';
    mockObs.trigger?.();
    delete mockDataset.theme;
    mockObs.trigger?.();
    unsubscribe();
    assert.equal(mockObs.disconnected, true);
    assert.deepEqual(seenThemes, ['closure', 'ursus', 'protocol', 'endfield']);

    // 3. R4A-P0-2 & R4A-P1-6b: HudStripApp collapsed mini bar & expanded DPS tab rendering
    const { default: HudStripApp } = await import('./HudStripApp');
    (globalThis as Record<string, unknown>).document = {
      documentElement: { dataset: { theme: 'ursus' } },
    };

    // Collapsed mini bar with live telemetry before round settlement (428万 / 2,000万 Boss HP -> floored 21%)
    const liveTeleBossReport = {
      capture: { match: 801, round: 14, self: 1 },
      battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
      players: { 1: '测试博士', 2: '队友二号', 3: '三号队员', 4: '四号队员' },
      rounds: { 14: { phase: 'boss' } },
      telemetry: {
        scope: 'coop_boss',
        coverage: 'full',
        logic_seconds: 32,
        team_total_damage: 4_280_000,
        enemy_pool: {
          boss: { enemy_id: 'enemy_9013_acstmk', name: '假想敌：胄', hp: 15_720_000, max_hp: 20_000_000 },
        },
        operators: [
          { char_id: 'char_1035_wisdel', name: '维什戴尔', seat: 1, on_field: true, total_damage: 1_860_000, active_dps: 58_125, share_ratio: 0.4346 },
          { char_id: 'char_4046_ebnhlz', name: '黑键', seat: 1, on_field: true, total_damage: 1_420_000, active_dps: 44_375, share_ratio: 0.3318 },
          { char_id: 'char_4064_mlynar', name: '玛恩纳', seat: 1, on_field: true, total_damage: 1_000_000, active_dps: 31_250, share_ratio: 0.2336 },
        ],
        rounds: {},
      },
    };
    const miniHtml = renderToStaticMarkup(
      createElement(HudStripApp, {
        previewState: {
          open: true,
          locked: false,
          collapsed: true,
          scale: 'md',
          shortcut: '',
          shortcutAvailable: false,
          status: 'listening',
          report: liveTeleBossReport,
          guide: { round: 14, compTitle: '', paceTip: '' },
        },
        initialPage: 'dps',
        previewScale: 'md',
      }),
    );
    assert.match(miniHtml, /428万/);
    assert.match(miniHtml, /#1 测试博士.*?21%/);
    assert.doesNotMatch(miniHtml, /186万/);
    assert.doesNotMatch(miniHtml, /\(0\.0%\)/);

    // Expanded DPS tab with pre-Boss eliminated seat 2 (R10阵亡) and official Top-3 seat 3 (≥174.7万)
    const elimBossReport = {
      capture: { match: 802, round: 14, self: 1 },
      battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
      players: { 1: '测试博士', 2: '阵亡二号', 3: '三号队员', 4: '四号队员' },
      eliminated: { 2: 10 },
      rounds: {
        14: {
          phase: 'boss',
          boss_hp: 10_000_000,
          boss_status: 'settlement',
          boss_damage: { 1: 3_000_000, 2: 0, 4: 2_192_000 },
          boss_official: [
            { player: 3, identifier: 102, char_id: 'char_4116_blkkgt', operator_name: '锏', damage: 1_747_000 },
          ],
        },
      },
    };
    const expandedDpsHtml = renderToStaticMarkup(
      createElement(HudStripApp, {
        previewState: {
          open: true,
          locked: false,
          collapsed: false,
          scale: 'md',
          shortcut: '',
          shortcutAvailable: false,
          status: 'listening',
          report: elimBossReport,
          guide: { round: 14, compTitle: '', paceTip: '' },
        },
        initialPage: 'dps',
        previewScale: 'md',
      }),
    );
    assert.match(expandedDpsHtml, /data-eliminated="true"[^>]*>.*?阵亡二号.*?R10阵亡/);
    assert.doesNotMatch(expandedDpsHtml, /阵亡二号.*?0\.0%/);
    assert.match(expandedDpsHtml, /三号队员.*?≥174\.7万/);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
    if (prevMO === undefined) {
      delete (globalThis as Record<string, unknown>).MutationObserver;
    } else {
      (globalThis as Record<string, unknown>).MutationObserver = prevMO;
    }
  }

  // 4. R4A-P1-5: battleReports.css switches right-rail 4-seat cards to 2x2 grid at <=1180px and xl font scale without clipping 已淘汰 · R10
  const reportsCss = readFileSync(new URL('./battleReports.css', import.meta.url), 'utf8');
  assert.match(reportsCss, /html\[data-font-scale="xl"\]\s+\.d-report-seat-cards:not\(\[data-solo="true"\]\)\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(reportsCss, /@media\s*\(max-width:1180px\)\s*\{[^}]*\.d-report-seat-cards:not\(\[data-solo="true"\]\)\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(reportsCss, /\.d-seat-eliminated-body\s*\{[^}]*min-width:0[^}]*white-space:nowrap/);
});

test('协议新旧战报共用 1s 窗：开场不放大、跨采样插值、旧非累计序列保留原速率', () => {
  const old = [
    { t: 0.1, total: 100_000, dps: 1_000_000 },
    { t: 1, total: 1_000_000, dps: 1_000_000 },
    { t: 1.1, total: 1_336_000, dps: 3_360_000 },
    { t: 1.6, total: 1_436_000, dps: 200_000 },
  ];
  const model = buildDpsAreaChartModel(old);
  assert.deepEqual(model.samples.map(p => p.dps), [100_000, 1_000_000, 1_236_000, 836_000]);
  assert.deepEqual(model.peakPt, { t: 1.1, total: 1_336_000, dps: 1_236_000 });
  assert.equal(old[2].dps, 3_360_000);
  assert.deepEqual(buildDpsAreaChartModel(model.samples), model);
  assert.equal(buildDpsAreaChartModel([{ t: 4, total: 4001, dps: 1000.2 }]).peakPt.dps, 1000.3);
  assert.equal(buildDpsAreaChartModel([{ t: 60, total: 6_000_000, dps: 100_000 }]).peakPt.dps, 100_000);
  for (const legacy of [old.map(p => ({ ...p, total: 0 })), [...old, { t: 2, total: 1, dps: 50 }]]) {
    const original = buildDpsAreaChartModel(legacy);
    assert.equal(original.windowed, false);
    assert.deepEqual(original.samples, legacy);
    assert.equal(original.peakPt.dps, 3_360_000);
  }
  // 桶宽不足一秒也不得从累计值重新差分出伪峰。
  const burst = buildDpsAreaChartModel(Array.from({ length: 31 }, (_, i) => ({
    t: i / 10, total: i >= 10 ? 336_000 : 0, dps: i === 10 ? 3_360_000 : 0,
  })));
  assert.equal(burst.maxDps, 336_000);
  assert.equal(burst.peakPt.dps, burst.maxDps);
});

test('协议首领原始峰值独立于抽稀曲线，旧战报与无效峰值仍按留存采样计算', () => {
  const timeline = bossPeak.segments.flatMap(([begin, end, extra]) =>
    Array.from({ length: end - begin + 1 }, (_, i) => ({
      t: (begin + i) / 10, total: (begin + i) * bossPeak.damagePerTick + extra, dps: 0,
    })));
  assert.equal(timeline.length, 1351);
  const [peak_dps, peak_dps_sec] = bossPeak.expected;
  const raw = { source: 'protocol_wire', coverage: 'protocol', scope: 'coop_boss', logic_seconds: 135.2 };
  for (const [index, tick] of bossPeak.checkpoints.entries()) {
    const kept = timeline.filter((p, i) => p.t <= tick / 10 &&
      (i % (2 << index) === 0 || [20.7, 20.9, 21.8].includes(p.t) || p.t >= tick / 10 - 1));
    assert.ok(kept.length <= 900);
    const sampled = buildDpsAreaChartModel(kept).peakPt;
    assert.deepEqual([sampled.dps, sampled.t], bossPeak.expected);
  }
  const sparse = [timeline[0], timeline.at(-1)!];
  const readout = (extra: object) => buildDpsReadout(
    readCombatTelemetry({ ...raw, timeline: sparse, ...extra }), 'all', false, null);
  const captured = readout({ peak_dps, peak_dps_sec });
  assert.equal(captured.peakDps, peak_dps);
  assert.equal(captured.model.peakPt.t, peak_dps_sec);
  const sampled = buildDpsAreaChartModel(sparse).peakPt.dps;
  assert.notEqual(sampled, peak_dps);
  for (const extra of [{}, { peak_dps }, { peak_dps: -1, peak_dps_sec }, { peak_dps, peak_dps_sec: 136 }]) {
    assert.equal(readout(extra).peakDps, sampled);
  }
  assert.equal(readout({ peak_dps: 0, peak_dps_sec: 0 }).peakDps, 0);
  const report = readBattleReport({
    capture: { match: 12, round: 14, phase: 'boss' }, players: { 1: '' },
    rounds: { 14: { phase: 'boss', boss_duration: 135.2, peak_dps, peak_dps_sec, boss_timeline: sparse.map(p => [p.t, p.total]) } },
  });
  assert.equal(report.telemetry!.rounds[14].peakDpsSec, 21.8);
  assert.ok(renderToStaticMarkup(createElement(BattleReportTelemetry, { report }))
    .includes(`峰值 ${formatTelemetryRate(peak_dps)} @ 21.8s`));
  const legacy = readBattleReport({
    capture: { match: 12, round: 14, phase: 'boss' }, players: { 1: '' },
    rounds: { 14: { phase: 'boss', boss_duration: 135.2, boss_timeline: sparse.map(p => [p.t, p.total]) } },
  });
  assert.equal(legacy.telemetry!.rounds[14].peakDps, undefined);
  assert.equal(buildDpsReadout(legacy.telemetry, 'all', false, null).peakDps, sampled);
  const waiting = readBattleReport({
    capture: { match: 12, round: 15, phase: 'boss' }, players: { 1: '' },
    rounds: {
      14: { phase: 'settle', peak_dps, peak_dps_sec, boss_timeline: sparse.map(p => [p.t, p.total]) },
      15: { phase: 'boss', boss_hp: 2_000_000 },
    },
  }).telemetry!;
  assert.equal(waiting.rounds[14].peakDps, peak_dps);
  assert.equal(waiting.peakDps, undefined);
  assert.equal(buildDpsReadout(waiting.rounds[15], 'all', true, null).peakDps, null);
});

test('保存指纹识别只变更峰值或时刻的单轮与最新轮快照，重复快照不重写', async () => {
  const config = { dir: '', defaultDir: '', isCustom: false, count: 0, maxCount: 100 };
  let saves = 0;
  const noop = () => {};
  const persistence = new ReportPersistence({
    load: async () => ({ config, records: [] }),
    save: async () => { saves++; return { ok: true }; },
    remove: async () => ({ ok: true }), openDir: async () => true, resetDir: async () => ({ config }),
    chooseDir: async () => ({ config, canceled: true, migratedCount: 0 }),
  }, noop, noop, noop, noop, noop, noop);
  await persistence.restore('load');
  const entry = updateLiveReport({ history: [] }, bossDpsFixture(), 1, 1000).live!;
  const persist = () => persistence.persist([structuredClone(entry)]);
  await persist();
  const snap = entry.report.telemetry!;
  Object.assign(snap.rounds[14], { peakDps: 2000, peakDpsSec: 1 });
  await persist();
  snap.rounds[14].peakDpsSec = 1.1;
  await persist();
  Object.assign(snap, { peakDps: 3000, peakDpsSec: 2 });
  await persist();
  snap.peakDps = 4000;
  await persist();
  await persist();
  assert.equal(saves, 5);
});

function bossDpsFixture() {
  const round = (duration: number, total: number, name: string, timeline: number[][]) => ({
    scope: 'coop_boss', source: 'protocol_wire', coverage: 'protocol',
    logic_seconds: duration, team_total_damage: total,
    operators: [
      { char_id: 'char_4046_ebnhlz', seat: 1, total_damage: total / 10 },
      { char_id: 'char_4133_logos', seat: 2, total_damage: total * 0.8 },
    ],
    timeline: timeline.map(([t, amount, dps]) => ({ t, total: amount, dps })),
    enemy_pool: { boss: { name, max_hp: 100_000, hp: 100_000 - total } },
  });
  const r14 = round(23.6, 23_600, '普通首领', [[0.1, 23_600, 236_000], [23.6, 23_600, 0]]);
  const r15 = round(36.2, 72_400, '隐藏首领', [
    [0.1, 1000, 10_000], [1, 10_000, 10_000], [1.1, 13_360, 33_600],
    [1.6, 14_360, 2000], [31.6, 68_360, 1800], [33.6, 72_400, 2020], [36.2, 72_400, 0],
  ]);
  return readBattleReport({
    capture: { match: 912, round: 15, self: 1, phase: 'boss' },
    players: { 1: '测试席一', 2: '测试席二' },
    battle_config: { mode_id: 'mode_multi_hard' }, defeated_boss_rounds: [14],
    rounds: {
      14: { phase: 'settle', boss_ended: true, boss_hp: 23_600 },
      15: { phase: 'boss', boss_hp: 100_000, boss_live_hp: 27_600 },
    },
    telemetry: { ...round(59.8, 96_000, '隐藏首领', []), timeline: r15.timeline, rounds: { 14: r14, 15: r15 } },
  });
}

test('隐藏 R15 备战重开：不能用累计帧补本轮的血池、伤害和干员', () => {
  const report = bossDpsFixture();
  report.mode = 'mode_single_7';
  report.livePhase = 'special_prep';
  const root = report.telemetry!;
  const r15 = root.rounds[15];
  const r14 = root.rounds[14];
  r14.teamTotalDamage = 977996;
  r14.operators[0].name = '空弦';
  r14.operators[0].totalDamage = 487167;
  r14.operators.length = 1;
  r14.enemyPool!.boss!.hp = 0;
  r14.enemyPool!.boss!.maxHp = 977996;
  Object.assign(root, r14, { rounds: { 14: r14 } });
  Object.assign(report.rounds[1], { phase: 'special_prep', bossHp: null, bossLiveHp: null });
  const boss = (number: number) => renderToStaticMarkup(createElement(BossDamage, {
    report, number, onRound() {}, reference: null, onPreview() {},
  }));
  assert.match(boss(14), /97\.8万/);
  assert.match(boss(14), /空弦/);
  assert.match(boss(15), /R15 首领备战中，等待首击/);
  assert.doesNotMatch(boss(15), /97\.8万|空弦|首领削血总览|100% 已削血/);
  const live = renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
  assert.doesNotMatch(live, /普通首领|秒伤趋势曲线图/);
  root.rounds[15] = { ...r15, operators: [], teamTotalDamage: 0, timeline: [],
    enemyPool: { ...r15.enemyPool!, boss: { ...r15.enemyPool!.boss!, hp: 100000 } } };
  assert.match(boss(15), /首领血量 10万.*等待首击/);
  assert.doesNotMatch(boss(15), /空弦|首领削血总览/);
  root.rounds[15] = r15;
  report.livePhase = report.rounds[1].phase = 'boss';
  assert.match(boss(15), /7\.2万/);
  assert.doesNotMatch(boss(15), /空弦|97\.8万/);
});

test('单人双首领：全队总伤、时长、未归属和导出使用同一口径', () => {
  const snap = (team_total_damage: number, total_damage: number, logic_seconds: number) => ({
    scope: 'solo_stronghold', coverage: 'protocol', source: 'protocol_wire', team_total_damage, logic_seconds,
    operators: [{ char_id: 'char_4133_logos', seat: 1, total_damage }],
  });
  const r14 = snap(977996, 977996, 21.2);
  const r15 = snap(1567239, 1482724, 34);
  const report = readBattleReport({
    capture: { round: 15, self: 1, phase: 'end' }, players: { 1: '' }, battle_config: { mode_id: 'mode_single_7' },
    rounds: { 14: { phase: 'settle', boss_damage: { 1: 977996 } }, 15: { phase: 'settle', boss_damage: { 1: 1567239 } } },
    telemetry: { ...snap(2545235, 2460720, 55.2), rounds: { 14: r14, 15: r15 } },
  });
  const render = () => renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
  const exported = () => summarizeBattleReport({ label: '', seenAt: 0 }, report, false, new Date());
  assert.equal(buildDpsReadout(report.telemetry!.rounds[15], 'all', false, null).chartAvgDps, 1567239 / 34);
  assert.equal(exported().telemetryOperators[0].totalDamage, 2460720);
  assert.equal(exported().telemetryOperators[0].shareText, '96.7%');
  for (const html of [render(), renderBattleReportHtml(exported(), '')]) {
    assert.match(html, /254\.5万/);
    assert.match(html, /4\.6万\/s/);
    assert.match(html, /已归属干员 246\.1万 · 未归属\/断档 8\.5万/);
  }
  // 当前轮仍是 R15，旧档仅保留 R14 根帧时须携带对应轮号。
  report.telemetry = readCombatTelemetry({ ...r14, retained_round: 14 });
  assert.deepEqual(exported().bosses.map(boss => [boss.number, boss.totalOperators]), [[14, 1], [15, 0]]);
  for (const html of [render(), renderBattleReportHtml(exported(), '')]) assert.doesNotMatch(html, /未归属\/断档/);
});

function bossWire(number: number) {
  const hidden = number === 15;
  const team = hidden ? 1567239 : 977996;
  const seconds = hidden ? 34 : 21.2;
  const operators = [
    { char_id: 'char_332_archet', name: '空弦', seat: 1, total_damage: hidden ? 642432 : 487167 },
    { char_id: 'char_4080_lin', name: '林', seat: 1, total_damage: hidden ? 440292 : 300000 },
    { char_id: 'char_237_gravel', name: '砾', seat: 1, total_damage: hidden ? 400000 : 190829 },
  ];
  const row = {
    phase: 'boss', boss_status: 'settlement', boss_damage: { 1: team }, boss_duration: seconds,
    boss_timeline: [[0.3, 3000], [3, 300000], [4, 400000], [seconds, team]], boss_gaps: [3],
    peak_dps: 100000, peak_dps_sec: 4,
    boss_official: operators.slice(0, 2).map((op, i) => ({
      identifier: 4000 + i, player: 1, char_id: op.char_id, operator_name: op.name, damage: op.total_damage,
    })),
    boss_uplink_rows: operators.map((op, i) => ({
      attacker: 70 + i, source: 1, player: 1, char_id: op.char_id, operator_name: op.name, damage: op.total_damage,
    })),
  };
  const frame = { scope: 'solo_stronghold', coverage: 'protocol', source: 'protocol_wire', operators,
    team_total_damage: team, logic_seconds: seconds, peak_dps: 100000, peak_dps_sec: 4,
    timeline: row.boss_timeline.map(([t, total]) => ({ t, total, gap: t === 3, dps: t === 3 ? null : 0 })) };
  return { capture: { match: 1901, round: number, self: 1, phase: 'boss' }, players: { 1: '一席' },
    battle_config: { mode_id: 'mode_single_7', catalog_version: 'V3_1_1' },
    rounds: { [number]: row }, telemetry: { ...frame, rounds: { [number]: frame } } };
}

async function renderBossHud(report: ReturnType<typeof bossWire> | object, round: number) {
  const { default: HudStripApp } = await import('./HudStripApp');
  const prev = globalThis.document;
  try {
    Object.assign(globalThis, { document: { documentElement: { dataset: { theme: 'endfield' } } } });
    return renderToStaticMarkup(createElement(HudStripApp, { ribbonV2: true, initialExpanded: true,
      initialRibbonTab: 'telem', initialPage: 'dps', previewState: {
        open: true, locked: false, collapsed: false, status: 'listening', shortcut: '', report,
        guide: { round, compTitle: '', paceTip: '' },
      } })).replace(/<[^>]+>/g, ' ');
  } finally {
    if (prev === undefined) Reflect.deleteProperty(globalThis, 'document');
    else globalThis.document = prev;
  }
}

test('R14 单点结算与已存零秒伪峰：保留总伤，不推算时长和速率', async () => {
  const raw = { capture: { match: 1, round: 14, self: 1, phase: 'settle' }, players: { 1: '' },
    battle_config: { mode_id: 'mode_single_7' },
    rounds: { 14: { phase: 'settle', boss_ended: true, boss_damage: { 1: 192039 } } } };
  const frame = { scope: 'solo_stronghold', source: 'protocol_wire', coverage: 'protocol',
    team_total_damage: 192039, logic_seconds: null, timeline: [] };
  const point = { t: 0, total: 192039, dps: 192039 };
  const old = { ...frame, logic_seconds: 1, peak_dps: 192039, peak_dps_sec: 0, timeline: [point] };
  for (const telemetry of [undefined, { ...frame, rounds: { 14: frame } }, { ...old, rounds: { 14: old } }]) {
    const input = { ...raw, telemetry };
    const report = readBattleReport(input);
    const snap = report.telemetry!.rounds[14];
    assert.equal(snap.teamTotalDamage, 192039);
    assert.equal(snap.logicSeconds, null);
    assert.equal(snap.peakDps, undefined);
    if (telemetry?.timeline.length) assert.equal(snap.timeline[0].dps, null);
    const stats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
    for (const view of [stats, await renderBossHud(input, 14), renderToStaticMarkup(createElement(BossDamage,
      { report, number: 14, onRound() {}, onPreview() {}, reference: null }))]) {
      assert.ok(view.includes('19.2万'), 'R14 结算累计');
      assert.doesNotMatch(view, /19\.2万\/s/);
    }
    assert.match(stats, /交战时长<\/small><strong>—/);
    assert.match(stats, /全程平均 DPS<\/small><strong>—/);
    assert.match(stats, /末段输出 DPS<\/small><strong>—/);
    assert.match(stats, /峰值 DPS[^<]*<\/small><strong class="is-cyan">—/);
  }
  // 已保存的历史记录直接使用 camelCase 快照，不再经过协议解析。
  const saved = readBattleReport({ ...raw, telemetry: frame });
  Object.assign(saved.telemetry!, { timeline: [point], logicSeconds: 1, peakDps: 192039, peakDpsSec: 0 });
  const readout = buildDpsReadout(saved.telemetry, 'all', false, null);
  assert.deepEqual([readout.model.samples, readout.peakDps, readout.currentDps, readout.chartAvgDps], [[], null, null, null]);
  const html = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: saved }));
  assert.match(html, /交战时长<\/small><strong>—/);
  assert.doesNotMatch(html, /19\.2万\/s/);
});

test('R14 重开后直接结算：全队累计更新，保留断档前的有效峰值', async () => {
  const input = { ...bossWire(14), capture: { match: 1, round: 14, phase: 'settle', self: 1 }, telemetry: undefined,
    rounds: { 14: { phase: 'settle', boss_ended: true, boss_duration: 50.4, boss_damage: { 1: 192039 },
      boss_timeline: [[1, 19716], [50.4, 102933]], peak_dps: 19716, peak_dps_sec: 1 } } };
  const report = readBattleReport(input);
  const readout = buildDpsReadout(report.telemetry!.rounds[14], 'all', false, null);
  assert.deepEqual([readout.peakDps, readout.model.peakPt.t], [19716, 1]);
  const stats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
  assert.match(stats, /峰值 DPS[^<]*<\/small><strong class="is-cyan">2万\/s/);
  for (const view of [stats, await renderBossHud(input, 14)]) {
    assert.ok(view.includes('19.2万'));
    assert.doesNotMatch(view, /19\.2万\/s/);
  }
});

test('310 的零时累计只作窗口基线，首秒及稀疏采样都只算增量', () => {
  for (const [seconds, delta, rate] of [[3, 3, 1], [3, 0, 0], [0.3, 3, 3]]) {
    const report = readBattleReport({ capture: { match: 1, round: 14, self: 1 }, players: { 1: '' }, rounds: { 14: {
      phase: 'boss', boss_duration: Math.max(1, seconds), boss_timeline: [[0, 192039], [seconds, 192039 + delta]],
    } } });
    const snap = report.telemetry!.rounds[14];
    assert.deepEqual(snap.timeline.map(p => p.dps), [null, rate]);
    const dps = buildDpsReadout(snap, 'all', false, null);
    assert.deepEqual(dps.model.samples.map(p => p.t), [seconds]);
    assert.equal(dps.peakDps, rate);
  }
});

test('R14 断档结算：HUD、首领、伤害统计和导出共用本轮余血上限', () => {
  for (const live of [297000, 200000]) {
    const remain = live === 297000 ? 207961 : 200000;
    const frame = { scope: 'solo_stronghold', coverage: 'protocol', source: 'protocol_wire',
      team_total_damage: 192039, logic_seconds: 50.4,
      enemy_pool: { live_hp: live, live_max_hp: 400000, boss: { hp: live, max_hp: 400000 } } };
    const report = readBattleReport({ capture: { match: 1, round: 14, phase: 'settle', self: 1 }, players: { 1: '' },
      battle_config: { mode_id: 'mode_single_7' }, telemetry: { ...frame, rounds: { 14: frame } },
      rounds: { 14: { phase: 'settle', boss_status: 'settlement', boss_ended: true, boss_hp: 400000,
        boss_live_hp: live, boss_dealt_hp: 400000 - live, boss_damage: { 1: 192039 } } } });
    const hud = buildHudBossTeamData({ parsed: report, bossRound: report.rounds[0], bossPool: null,
      bossLeader: null, soloMode: true, selfSeat: 1, bossElapsedSec: 50.4 });
    assert.deepEqual([hud.bossHp, hud.hpPct], [remain, live === 297000 ? 52 : 50]);
    const boss = renderToStaticMarkup(createElement(BossDamage, { report, number: 14, onRound() {}, onPreview() {}, reference: null }));
    assert.ok(boss.includes(`首领剩余</small><b class="is-alert">${formatTelemetryTotal(remain)}`));
    assert.ok(boss.includes(live === 297000 ? '已削血 48% · 剩余 52%' : '已削血 50% · 剩余 50%'));
    const stats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
    assert.ok(stats.includes(`剩余生命 <b>${formatTelemetryTotal(remain)}</b>`));
    const summary = summarizeBattleReport({ label: '', seenAt: 0 }, report, false, new Date());
    assert.equal(summary.bosses[0].bossRemainHp, remain);
  }
});

test('同源四视图：R15 断档保留队伍分母和独立余量扇区，R14 无差额', async () => {
  for (const n of [15, 14]) {
    const raw = bossWire(n);
    const report = readBattleReport(raw);
    const team = n === 15 ? 1567239 : 977996;
    const share = n === 15 ? '41.0%' : '49.8%';
    const hud = await renderBossHud(raw, n);
    const stats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
    const boss = renderToStaticMarkup(createElement(BossDamage, { report, number: n, onRound() {}, onPreview() {}, reference: null }));
    const summary = summarizeBattleReport({ label: '', seenAt: 0 }, report, false, new Date());
    const html = renderBattleReportHtml(summary, '');
    const dps = buildDpsReadout(report.telemetry!.rounds[n], 'all', true, null);
    assert.deepEqual([dps.peakDps, dps.model.peakPt.t], [100000, 4]);
    assert.equal(dps.chartAvgDps, team / raw.telemetry.logic_seconds);
    for (const view of [hud, stats, boss, html]) assert.ok(view.includes(formatTelemetryTotal(team)), `R${n} 总伤`);
    assert.match(hud, n === 15 ? /空弦.*41%/ : /空弦.*50%/);
    for (const view of [stats, html]) {
      assert.ok(view.includes(share) && view.includes('4.6万/s'), `R${n} 伤害统计及 HTML`);
      assert.equal(view.includes('未归属/断档 8.5万'), n === 15);
    }
    assert.ok(boss.includes(`空弦<em>${share}</em>`));
    assert.ok(boss.includes(`空弦: ${formatTelemetryTotal(raw.telemetry.operators[0].total_damage)} (${share})`));
    assert.ok(boss.split('参战干员首领输出排行').at(-1)!.includes(`<small>${share}</small>`));
    assert.equal(boss.includes('未归属/断档: 8.5万 (5.4%)'), n === 15);
    assert.equal(summary.bosses[0].operators[0].shareText, share);
    assert.equal(summary.telemetryOperators[0].shareText, share);
  }
});

test('四视图缺席位结算：击破血量、具名小计均不能覆盖协议曲线总伤', async () => {
  const raw = bossWire(15);
  const { boss_damage, boss_status, ...row } = raw.rounds[15];
  for (const status of [undefined, boss_status]) {
    const input = { ...raw, telemetry: undefined, defeated_boss_rounds: [15],
      rounds: { 15: { ...row, boss_status: status, boss_ended: true, boss_hp: 1566825, boss_live_hp: 0, boss_dealt_hp: 1566825 } } };
    const report = readBattleReport(input);
    const stats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
    const boss = renderToStaticMarkup(createElement(BossDamage, { report, number: 15, onRound() {}, onPreview() {}, reference: null }));
    const summary = summarizeBattleReport({ label: '', seenAt: 0 }, report, false, new Date());
    const hud = buildHudBossTeamData({ parsed: report, bossRound: report.rounds[0], bossPool: null,
      bossLeader: null, soloMode: true, selfSeat: 1, bossElapsedSec: 34 });
    const total = boss_damage[1];
    assert.equal(hud.teamTotal, total);
    assert.equal(hud.teamDps, total / 34);
    assert.equal(telemetryDamage(report.telemetry).attributed, 1482724);
    assert.equal(telemetryDamage(report.telemetry).total, total);
    assert.equal(summary.bosses[0].hasProportionalSplit, false);
    assert.equal(summary.bosses[0].total?.value, total);
    assert.match(await renderBossHud(input, 15), /156\.7万/);
    assert.match(stats, /156\.7万.*未归属\/断档 8\.5万/);
    assert.match(boss, /累计输出<\/small><b>156\.7万<\/b>/);
    assert.match(renderBattleReportHtml(summary, ''), /class="boss-wave[^>]*>.*?<strong>156\.7万<\/strong>/);
  }
});

test('实时 HUD 和多人副屏只取当前首领，首击后无具名行也不能回借 R14', async () => {
  const raw = bossWire(14);
  for (const phase of ['special_prep', 'boss']) {
    for (const damage of phase === 'boss' ? [0, 1500] : [0]) {
      const row = { phase, boss_damage: { 1: damage }, boss_duration: 1 };
      const input = { ...raw, capture: { ...raw.capture, round: 15, phase }, defeated_boss_rounds: [14],
        rounds: { 14: { ...raw.rounds[14], boss_ended: true, phase: 'settle' }, 15: row } };
      const hud = await renderBossHud(input, 15);
      assert.doesNotMatch(hud, /97\.8万|已击破|空弦|48\.7万/);
      const parsed = readBattleReport({ ...input, players: { 1: '一席', 2: '二席' }, battle_config: { mode_id: 'mode_multi_hard' } });
      const companion = buildHudCompanionOverlayData({ parsed, mode: 'dps' });
      assert.equal(companion.rows.find(r => r.seat === 1)?.damage, damage);
      if (damage) {
        const named = await renderBossHud({ ...input, rounds: { ...input.rounds, 15: { ...row,
          boss_official: [{ player: 1, identifier: 5010, operator_name: '蓝毒', char_id: 'char_129_bluep', damage }] } } }, 15);
        assert.match(named, /蓝毒/);
        assert.doesNotMatch(named, /空弦|48\.7万/);
      }
    }
  }
  assert.match(await renderBossHud(raw, 14), /空弦/);
});

test('旧档保留轮与 R15 等待帧：R14 有均伤和时长，不借 R15 标题', () => {
  const raw = bossWire(14);
  const input = { ...raw, capture: { ...raw.capture, round: 15, phase: 'special_prep' }, defeated_boss_rounds: [14],
    rounds: { ...raw.rounds, 15: { phase: 'special_prep' } } };
  for (const legacy of [false, true]) {
    const report = readBattleReport({ ...input, telemetry: legacy ? { ...raw.telemetry, retained_round: 14, rounds: {} } : raw.telemetry });
    const stats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
    assert.match(stats, /交战时长<\/small><strong>21\.2s/);
    assert.doesNotMatch(stats, /走势 · R15 首领/);
    if (legacy) assert.match(stats, /走势 · R14 首领 \(21\.2s\)/);
    else assert.doesNotMatch(stats, /秒伤趋势曲线图/);
    const exported = renderBattleReportHtml(summarizeBattleReport({ label: '', seenAt: 0 }, report, false, new Date()), '');
    for (const view of [stats, exported]) assert.ok(view.includes('4.6万/s') && view.includes('97.8万'));
  }
});

test('Android 分轮原始采样与 PC 对齐；无具名行仍可导出协议摘要，单点后断档保留提示', () => {
  const raw = bossWire(15);
  const input = { ...raw, telemetry: undefined, rounds: { ...bossWire(14).rounds, ...raw.rounds } };
  const report = readBattleReport(input, { assumeCurrentSeason: true });
  const root = report.telemetry!;
  assert.deepEqual(readBossRoundCurves(input.rounds, input.battle_config.mode_id), root);
  assert.deepEqual([root.teamTotalDamage, telemetryDuration(root), telemetryDamage(root).attributed,
    telemetryDamage(root).unattributed], [2545235, 55.2, 2460720, 84515]);
  for (const n of [14, 15]) {
    const pc = readBattleReport(bossWire(n)).telemetry!.rounds[n];
    const values = (frame: typeof pc) => frame.operators.map(o => [o.name, o.seat, o.totalDamage]);
    assert.deepEqual(values(root.rounds[n]), values(pc));
    assert.equal(root.rounds[n].peakDps, pc.peakDps);
  }
  const html = (target = report) => renderBattleReportHtml(summarizeBattleReport({ label: '', seenAt: 0 }, target, false, new Date()), '');
  assert.match(html(), /累计总伤 254\.5万 · 全程平均 DPS 4\.6万\/s · 已归属干员 246\.1万 · 未归属\/断档 8\.5万/);
  const gap = readBattleReport({ ...input, rounds: { 15: { phase: 'settle', boss_ended: true, boss_duration: 3.2,
    boss_timeline: [[0.3, 3000], [3, 90000], [3.2, 100000]], boss_gaps: [3] } } });
  assert.match(renderToStaticMarkup(createElement(BattleReportTelemetry, { report: gap })), /数据缺口.*0\.3.*3s/);
  assert.match(html(gap), /累计总伤 10万 · 全程平均 DPS 3\.1万\/s/);
  const standalone = { ...report, rounds: [], bossRounds: [],
    telemetry: readCombatTelemetry({ coverage: 'protocol', team_total_damage: 400000, logic_seconds: 20 }) };
  assert.match(html(standalone), /累计总伤 40万 · 全程平均 DPS 2万\/s/);
});

test('D-ALL 历史双首领与单首领旧档：Boss 分轮、伤害统计累计与导出总伤严格同口径', () => {
  // 样本 1：双首领旧档（R14 仅观测 2,689,115 / 遥测 2,686,600；R15 结算 5,544,553 / 遥测 5,541,112）
  const dbl = readBattleReport({
    capture: { match: 601, round: 15, self: 1, phase: 'end' },
    players: { 1: '测试玩家' },
    battle_config: { mode_id: 'mode_single_7' },
    defeated_boss_rounds: [14, 15],
    rounds: {
      14: { phase: 'settle', boss_ended: true, boss_uplink: { 1: 2_689_115 }, boss_duration: 43.7 },
      15: { phase: 'settle', boss_ended: true, boss_status: 'settlement', boss_damage: { 1: 5_544_553 }, boss_duration: 80.0 },
    },
    telemetry: {
      scope: 'solo_stronghold', source: 'protocol_wire', coverage: 'protocol',
      logic_seconds: 123.7, team_total_damage: 8_227_712,
      operators: [
        { seat: 1, char_id: 'char_a', name: '主力甲', total_damage: 8_146_999, on_field: true },
      ],
      rounds: {
        14: {
          scope: 'solo_stronghold', source: 'protocol_wire', coverage: 'protocol',
          logic_seconds: 43.7, team_total_damage: 2_686_600,
          operators: [{ seat: 1, char_id: 'char_a', name: '主力甲', total_damage: 2_644_513, on_field: true }],
          timeline: [[1, 50_000], [43.7, 2_686_600]],
        },
        15: {
          scope: 'solo_stronghold', source: 'protocol_wire', coverage: 'protocol',
          logic_seconds: 80.0, team_total_damage: 5_541_112,
          operators: [{ seat: 1, char_id: 'char_a', name: '主力甲', total_damage: 5_502_486, on_field: true }],
          timeline: [[1, 100_000], [80.0, 5_541_112]],
        },
      },
    },
  });
  const dblSummary = summarizeBattleReport({ label: '双首领', seenAt: 0 }, dbl, false, new Date());
  assert.deepEqual(dblSummary.bosses.map(b => b.total?.value), [2_689_115, 5_544_553]);
  assert.match(dblSummary.telemetrySummary, /累计总伤 823\.4万 .*已归属干员 814\.7万 · 未归属\/断档 8\.7万/);
  const dblStats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: dbl }));
  assert.match(dblStats, /累计总伤<\/small><strong>823\.4万/);
  assert.match(dblStats, /已归属干员 814\.7万 · 未归属\/断档 8\.7万/);
  assert.match(renderBattleReportHtml(dblSummary, ''), /累计总伤 823\.4万/);

  // 样本 2：单首领旧档（结算 2,333,523，具名合计 2,338,811，遥测 2,333,100）
  const sgl = readBattleReport({
    capture: { match: 602, round: 14, self: 1, phase: 'end' },
    players: { 1: '测试玩家' },
    battle_config: { mode_id: 'mode_single_7' },
    defeated_boss_rounds: [14],
    rounds: {
      14: { phase: 'settle', boss_ended: true, boss_status: 'settlement', boss_damage: { 1: 2_333_523 }, boss_duration: 98.9 },
    },
    telemetry: {
      scope: 'solo_stronghold', source: 'protocol_wire', coverage: 'protocol',
      logic_seconds: 98.9, team_total_damage: 2_333_100,
      operators: [
        { seat: 1, char_id: 'char_b', name: '主力乙', total_damage: 2_338_811, on_field: true },
      ],
      rounds: {
        14: {
          scope: 'solo_stronghold', source: 'protocol_wire', coverage: 'protocol',
          logic_seconds: 98.9, team_total_damage: 2_333_100,
          operators: [{ seat: 1, char_id: 'char_b', name: '主力乙', total_damage: 2_338_811, on_field: true }],
          timeline: [[1, 30_000], [98.9, 2_333_100]],
        },
      },
    },
  });
  const sglSummary = summarizeBattleReport({ label: '单首领', seenAt: 0 }, sgl, false, new Date());
  const sglBoss = renderToStaticMarkup(createElement(BossDamage, { report: sgl, number: 14, onRound() {}, onPreview() {}, reference: null }));
  const sglStats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: sgl }));
  const sglHud = buildHudBossTeamData({ parsed: sgl, bossRound: sgl.rounds[0], bossPool: null,
    bossLeader: null, soloMode: true, selfSeat: 1, bossElapsedSec: 98.9 });
  assert.equal(sglSummary.bosses[0].total?.value, 2_338_811);
  assert.equal(sglHud.teamTotal, 2_338_811);
  assert.match(sglSummary.telemetrySummary, /累计总伤 233\.9万/);
  assert.match(sglBoss, /累计输出<\/small><b>233\.9万<\/b>/);
  assert.match(sglStats, /累计总伤<\/small><strong>233\.9万/);
  assert.match(renderBattleReportHtml(sglSummary, ''), /233\.9万/);
});

test('双首领累计保留两轮总伤与时长，峰值、曲线、均值线和血池只取 R15', () => {
  const report = bossDpsFixture();
  const render = () => renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
  const html = render();
  assert.match(html, /累计交战时长<\/small><strong>59\.8s/);
  assert.match(html, /累计总伤<\/small><strong>9\.6万/);
  assert.match(html, /全程平均 DPS<\/small><strong>1,605 \/s/);
  assert.match(html, /R15 峰值 DPS \(1s窗\)<\/small><strong class="is-cyan">1\.2万\/s/);
  assert.match(html, /实时 DPS 走势 · R15 首领 \(36\.2s\)/);
  assert.match(html, /峰值 1\.2万\/s @ 1\.1s/);
  assert.match(html, /本轮全队均值/);
  assert.match(html, /均值 2k\/s/);
  assert.match(html, /R15 首领 · 隐藏首领 \(36\.2s\)/);
  assert.match(html, /R15 当前实时 DPS<\/small><strong>0 \/s/);
  report.rounds[1].bossLiveHp = null;
  assert.match(render(), /前3单卡已观测 6\.5万（非实时剩余血量）/);
  const tele = report.telemetry!;
  tele.timeline = tele.rounds[14].timeline;
  tele.rounds[15].timeline = [];
  const missing = render();
  assert.doesNotMatch(missing, /秒伤趋势曲线图/);
  assert.match(missing, /R15 峰值 DPS<\/small><strong class="is-cyan">—/);
});

test('双首领新旧协议档均值线只认绘制轮，缺末轮不借根曲线，显式内存快照不继承协议', () => {
  const frame = (logic_seconds: number, team_total_damage: number) => ({
    logic_seconds, team_total_damage,
    operators: [{ char_id: 'char_4133_logos', seat: 1, total_damage: 45035 }],
    timeline: [{ t: 0, total: 0, dps: 0 }, { t: logic_seconds, total: team_total_damage, dps: 1000 }],
  });
  const protocol = { scope: 'coop_boss', source: 'protocol_wire', coverage: 'protocol' };
  const root = { ...protocol, ...frame(202.8, 59_525_943) };
  const r14 = frame(92.6, 26_526_150);
  const r15 = frame(110.2, 32_999_793);
  const render = (last?: object) => {
    const report = bossDpsFixture();
    report.telemetry = readCombatTelemetry({ ...root, rounds: { 14: r14, 15: last } });
    return renderToStaticMarkup(createElement(BattleReportTelemetry, { report }));
  };
  for (const source of [protocol, {}, { coverage: 'protocol' }, { source: 'protocol_wire' }]) {
    const html = render({ ...r15, ...source });
    assert.match(html, /全程平均 DPS<\/small><strong>29\.4万\/s/);
    assert.match(html, /均值 29\.9万\/s/);
    assert.doesNotMatch(html, /均值 29\.4万\/s/);
  }
  assert.doesNotMatch(render({ ...r15, logic_seconds: null }), /均值 .*?\/s/);
  assert.doesNotMatch(render(), /秒伤趋势曲线图|均值 29\.4万\/s/);
  const memory = readCombatTelemetry({ ...root, rounds: { 15: { ...r15, source: 'memory_readonly' } } })!.rounds[15];
  assert.equal(memory.source, 'memory_readonly');
  assert.equal(memory.coverage, 'full');
  assert.equal(buildDpsReadout(memory, 'all', false, 293520).chartAvgDps, 45035 / 110.2);
});

test('旧累计战报不能用部分时长除全部伤害，无伤等待轮不使既有时长失效', () => {
  const report = bossDpsFixture();
  report.defeatedBossRounds = [];
  for (const r of report.rounds) {
    r.bossDamage = {};
    r.bossUplink = {};
    r.bossDealtHp = null;
    r.bossHp = null;
    r.bossLiveHp = null;
  }
  const tele = report.telemetry!;
  tele.teamTotalDamage = 3000;
  tele.operators.forEach(op => { op.totalDamage = 1500; });
  tele.logicSeconds = 10;
  tele.rounds[14].logicSeconds = 10;
  tele.rounds[14].teamTotalDamage = 1000;
  tele.rounds[14].operators = [];
  const last = tele.rounds[15];
  last.teamTotalDamage = 2000;
  last.operators = [];
  const render = () => renderToStaticMarkup(createElement(BattleReportTelemetry, { report, live: true }));
  for (const duration of [null, 0]) {
    last.logicSeconds = duration;
    const html = render();
    assert.match(html, /累计交战时长<\/small><strong>—/);
    assert.match(html, /全程平均 DPS<\/small><strong>—/);
    assert.match(html, /累计总伤<\/small><strong>3,000/);
  }
  last.logicSeconds = 5;
  assert.match(render(), /累计交战时长<\/small><strong>15s/);
  assert.match(render(), /全程平均 DPS<\/small><strong>200 \/s/);
  last.logicSeconds = null;
  last.teamTotalDamage = 0;
  last.operators = [];
  assert.match(render(), /累计交战时长<\/small><strong>10s/);
});

test('单席筛选切到缺该席或仅一席的回合时恢复全队口径', () => {
  assert.equal(telemetrySeatFilter(2, [1, 2]), 2);
  for (const seats of [[1], [2], [1, 3], []]) assert.equal(telemetrySeatFilter(2, seats), 'all');
  const snap = bossDpsFixture().telemetry!.rounds[14];
  const dps = buildDpsReadout(snap, telemetrySeatFilter(2, [1]), false, 1000);
  assert.equal(dps.teamReference, false);
  assert.equal(dps.currentDps, 23600);
});

test('单席协议环图与明细均按 40 万计，未归属部分独立显示', () => {
  const report = readBattleReport({
    capture: { match: 915, round: 14, self: 1, phase: 'settle' }, players: { 1: '一席', 2: '二席' },
    battle_config: { mode_id: 'mode_multi_hard' },
    rounds: { 14: { boss_status: 'settlement', boss_damage: { 1: 400000, 2: 200000 } } },
    telemetry: { scope: 'coop_boss', coverage: 'protocol', team_total_damage: 600000, logic_seconds: 20,
      operators: [{ seat: 1, char_id: 'char_332_archet', name: '空弦', total_damage: 163965 },
        { seat: 2, char_id: 'char_4080_lin', name: '林', total_damage: 200000 }] },
  });
  // 在同次 SSR 渲染内触发真实席位按钮的状态更新，不依赖桌面进程。
  function selectFirstSeat(node: ReactNode) {
    if (!isValidElement<{ children?: ReactNode; 'aria-label'?: string }>(node)) return;
    if (node.props['aria-label'] === '席位筛选') {
      const button = Children.toArray(node.props.children)[1];
      assert.ok(isValidElement<{ 'aria-pressed': boolean; onClick(): void }>(button));
      if (!button.props['aria-pressed']) button.props.onClick();
    } else Children.forEach(node.props.children, selectFirstSeat);
  }
  function SelectedSeat() {
    const view = BattleReportTelemetry({ report });
    selectFirstSeat(view);
    return view;
  }
  const html = renderToStaticMarkup(createElement(SelectedSeat));
  const legend = html.split('class="d-donut-legend"')[1].split('</ul>')[0];
  assert.match(legend, /空弦.*41\.0%.*未归属\/断档.*59\.0%/);
  assert.match(html, /个人累计总伤<\/small><strong>40万/);
  assert.match(html, /<small>41\.0%<\/small>/);
});

function splitBossReports() {
  const splitWire = {
    capture: { match: 914, round: 14, self: 1, phase: 'settle' }, battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '一席', 2: '二席', 3: '三席', 4: '四席' },
    rounds: { 14: { boss_status: 'settlement', boss_damage: { 1: 400000, 2: 200000, 3: 200000, 4: 200000 },
      boss_plan: { group_sizes: [{ group: 1, players: 2, seats: [1, 2] }, { group: 2, players: 2, seats: [3, 4] }] } } },
    telemetry: { scope: 'coop_boss', coverage: 'protocol', team_total_damage: 1000000, logic_seconds: 20,
      operators: [100000, 200000, 200000, 100000].map((total_damage, i) => ({
        seat: i + 1, char_id: `unit_${i}`, name: `测试${i}`, total_damage, summon_damage: i ? 0 : 20000,
      })) },
  };
  const split = readBattleReport(splitWire);
  const devices = readBattleReport({ ...splitWire, telemetry: { ...splitWire.telemetry,
    stage_devices: [{ unit_id: 'trap', name: '场地', total_damage: 100000 }] } });
  return { split, devices };
}

test('多人单席按 40 万分成 25% 与 75%，全队扣除装置后只留 30 万净余量', () => {
  const { split, devices } = splitBossReports();
  const seatTotal = split.rounds[0].bossDamage[1];
  const seatNamed = split.telemetry!.operators.find(op => op.seat === 1)!.totalDamage;
  const seatRows = computeTelemetryAllocatedRows({ report: split, selectedRound: 'live', seatFilter: 1,
    shareDenom: seatTotal, visibleDamage: seatNamed });
  assert.equal(seatTotal, 400000);
  assert.deepEqual([seatNamed / seatTotal, ...seatRows.map(row => row.share)], [0.25, 0.75]);
  const damage = telemetryDamage(devices.telemetry);
  const teamRows = computeTelemetryAllocatedRows({ report: devices, selectedRound: 'live', seatFilter: 'all',
    shareDenom: damage.shareDenom, visibleDamage: damage.attributed });
  assert.deepEqual(teamRows.map(row => [row.seat, row.damage, row.share]), [[0, 300000, 1 / 3]]);
  const exported = summarizeBattleReport({ label: '', seenAt: 0 }, devices, false, new Date());
  const boss = exported.bosses[0];
  assert.deepEqual(boss.allocatedOperators.map(a => [a.seat, a.damage]), [[0, 300000]]);
  assert.ok([...boss.operators, ...boss.allocatedOperators].reduce((sum, op) => sum + op.share, 0) <= 100);
  const live = renderToStaticMarkup(createElement(BossDamage, { report: devices, number: 14, onRound() {}, onPreview() {}, reference: null }));
  const stats = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: devices }));
  for (const view of [live, stats, renderBattleReportHtml(exported, '')]) {
    assert.match(view, />全队<.*全队净余量.*30万.*33\.3%/);
    assert.doesNotMatch(view, />0席<|全队 · 全队净余量/);
  }
});

test('Electron 单席空态与全队参考走势隔离，跨轮保留有效席位、缺席回全队 [electron]', {
  skip: process.env.PRTS_ELECTRON_TESTS !== '1' && 'electron (run npm run test:electron)',
}, t => {
  const report = bossDpsFixture();
  const { split, devices } = splitBossReports();
  const rounds = report.telemetry!.rounds;
  Object.assign(rounds[14], { logicSeconds: 20.9, teamTotalDamage: 2_559_984 });
  rounds[14].operators[0].totalDamage = 45_035;
  rounds[15].operators[1].seat = 3;
  const probe = `
    import { act } from 'react';
    import { createRoot } from 'react-dom/client';
    import { BattleReportTelemetry } from './BattleReportTelemetry';
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.run = async () => {
      const root = createRoot(document.getElementById('app'));
      const report = ${JSON.stringify(report)};
      const el = s => document.querySelector(s);
      const check = (ok, msg) => { if (!ok) throw Error(msg); };
      const click = (s, i=0) => act(async () => document.querySelectorAll(s)[i].click());
      const select = async i => {
        await click('button[aria-label="切换回合伤害记录"]');
        await click('.d-dark-select-option', i);
      };
      const seats = '[aria-label="席位筛选"] button';
      const ref = '.d-tele-team-reference';
      await act(async () => root.render(<BattleReportTelemetry report={report}/>));
      await select(1);
      await click(seats, 1);
      check(el('.d-tele-kpi-grid').textContent.includes('2,155 /s'), '个人均伤');
      check(el('.d-tele-charts-grid').textContent.includes('单席无独立逐秒曲线')
        && !el('.d-tele-charts-grid [aria-label="秒伤趋势曲线图"]') && !el(ref).open, '单席空态');
      await click(ref+' summary');
      check(el(ref).open && el(ref+' [aria-label="秒伤趋势曲线图"]') && el(ref).textContent.includes('本轮全队均值'), '全队参考');
      await select(2);
      check(!el(ref).open && el(seats+'[aria-pressed=true]').textContent.includes('测试席一'), '跨轮有席');
      await select(1);
      await click(seats, 2);
      await select(2);
      check(!el(ref) && el(seats+'[aria-pressed=true]').textContent === '全队', '跨轮缺席');
      await select(0);
      await click(seats);
      await act(async () => root.render(<BattleReportTelemetry report={{...report,livePhase:'end'}} live={false}/>));
      check(!el(ref) && el('.d-tele-kpi-grid').textContent.includes('末段输出 DPS')
        && el('.d-tele-charts-grid [aria-label="秒伤趋势曲线图"]'), '累计结束态');
      const prep = {...report, livePhase:'special_prep', telemetry: {
        ...report.telemetry.rounds[14], rounds: {14:report.telemetry.rounds[14]},
      }};
      await act(async () => root.render(<BattleReportTelemetry report={prep}/>));
      await select(2);
      check(!el('.d-tele-kpi-grid') && el('.d-tele-empty').textContent.includes('R15 首领 · 等待首击'), '备战无串轮');
      await select(1);
      check(el('.d-tele-kpi-grid').textContent.includes('256万'), '切回 R14');
      const split = ${JSON.stringify(split)};
      const shares = () => [...document.querySelectorAll('.d-tele-total small')].map(el => parseFloat(el.textContent));
      await act(async () => root.render(<BattleReportTelemetry report={split}/>));
      await click(seats, 1);
      const stats = el('.d-tele-kpi-grid').textContent;
      check(stats.includes('40万') && stats.includes('2万/s'), '单席结算与均伤 ' + stats);
      check(shares().join(',') === '25,75', '单席具名与余量 ' + shares());
      await click(seats);
      await act(async () => root.render(<BattleReportTelemetry report={${JSON.stringify(devices)}}/>));
      const rates = shares();
      check(rates.reduce((a,b)=>a+b,0) <= 100 && rates.includes(33.3)
        && el('.d-tele-rows').textContent.includes('30万'), '扣除场地余量 ' + rates);
      await act(async () => root.unmount());
    };
  `;
  const bundle = buildSync({
    stdin: { contents: probe, loader: 'tsx', resolveDir: import.meta.dirname },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
  });
  createRequire(import.meta.url)('../../tests/activity-center-ui.test.cjs')(t, bundle.outputFiles[0].text);
});

test('战报宿主仅在当前局监听时展示实时 DPS，暂停、断连、结束与历史显示末段', async () => {
  const { default: Reports } = await import('./BattleReportsView');
  const noop = () => {};
  const report = bossDpsFixture();
  const records = updateLiveReport({ history: [] }, report, 1, 100);
  const render = (status: 'listening' | 'paused' | 'connecting', reportEnded = false, history = false) => {
    const feed = async () => ({ status, report: null, reportRun: 1 });
    return renderToStaticMarkup(createElement(Reports, {
      visible: true, api: { getState: feed, setEnabled: feed, onState: () => noop, showDiagnostics: async () => {} },
      shared: { status, reportEnded, records: history ? updateLiveReport(records, null, 1, 101) : records, setRecords: noop },
      sharedView: { openedKey: null, setOpenedKey: noop, tab: 'telemetry', setTab: noop, perspective: null,
        setPerspective: noop, bossFilter: null, setBossFilter: noop, previewFilter: null, setPreviewFilter: noop },
    }));
  };
  assert.match(render('listening'), /当前实时 DPS<\/small><strong>0 \/s/);
  for (const html of [render('paused'), render('connecting'), render('listening', true), render('listening', false, true)]) {
    assert.doesNotMatch(html, /当前实时 DPS/);
    assert.match(html, /末段输出 DPS<\/small><strong>2,020 \/s/);
  }
});

test('筛选单席后不显示全队峰值和末段或实时 DPS，曲线保留本轮全队均值', () => {
  const snapshot = bossDpsFixture().telemetry!.rounds[15];
  const personalAvg = snapshot.operators[0].totalDamage / snapshot.logicSeconds!;
  assert.equal(formatTelemetryRate(personalAvg), '200 /s');
  for (const live of [true, false]) {
    const single = buildDpsReadout(snapshot, 1, live, personalAvg);
    assert.equal(single.title, '全队参考 DPS 走势');
    assert.equal(formatTelemetryRate(single.chartAvgDps), '2,000 /s');
    assert.equal(single.peakDps, null);
    assert.equal(single.currentDps, null);
    assert.equal(single.model.peakPt.dps, 12_360);
  }
  const r14 = bossDpsFixture().telemetry!.rounds[14];
  Object.assign(r14, { logicSeconds: 20.9, teamTotalDamage: 2_559_984 });
  r14.operators[0].totalDamage = 45_035;
  const personal = r14.operators[0].totalDamage / r14.logicSeconds!;
  assert.equal(formatTelemetryRate(personal), '2,155 /s');
  const reference = buildDpsReadout(r14, 1, false, personal);
  assert.equal(reference.teamReference, true);
  assert.equal(reference.chartAvgDps, 2_559_984 / 20.9);
  assert.equal(reference.peakDps, null);
  assert.equal(reference.currentDps, null);
});

test('击破、战斗结束和中途归档均显示最后非零窗，真实对战允许零输出', () => {
  const report = bossDpsFixture();
  const render = (data: typeof report, live?: boolean) =>
    renderToStaticMarkup(createElement(BattleReportTelemetry, { report: data, live }));
  const assertFinished = (html: string) => {
    assert.doesNotMatch(html, /当前实时 DPS/);
    assert.match(html, /R15 末段输出 DPS<\/small><strong>2,020 \/s/);
  };
  assertFinished(render({ ...report, defeatedBossRounds: [14, 15] }));
  assertFinished(render({ ...report, rounds: report.rounds.map(r => ({ ...r, bossEnded: true })) }));
  assertFinished(render({ ...report, livePhase: 'end' }));
  assertFinished(render({ ...report, playerConnStates: { 1: 2 } }, true));
  assertFinished(render({ ...report, playerConnStates: { 1: 3 } }, true));
  assertFinished(render(report, false));
  const store = updateLiveReport({ history: [] }, report, 1, 100);
  const archived = updateLiveReport(store, null, 1, 110).history[0].report;
  assertFinished(render(archived));
  const snap = archived.telemetry!.rounds[15];
  snap.timeline = [{ t: 0, total: 0, dps: 0 }, { t: 1, total: 0, dps: 0 }];
  assert.match(render(archived), /末段输出 DPS<\/small><strong>—/);
  snap.timeline = [];
  assert.match(render(archived), /末段输出 DPS<\/small><strong>—/);
});

test('R15 restart leaves a visible gap and excludes incomplete windows on PC and Android', () => {
  const pairs = [...bossGap.before, ...bossGap.resume].map(([s, total]) => [s / 10, total]);
  const wire = readCombatTelemetry({ coverage: 'protocol', scope: 'solo_stronghold',
    timeline: pairs.map(([t, total]) => ({ t, total, dps: t >= 15.6 ? null : 0, gap: t === 15.6 })),
  })!;
  const report = readBattleReport({ players: { 1: '' }, capture: { round: 15, phase: 'boss' },
    rounds: { 15: { phase: 'boss', boss_duration: 16.1, boss_timeline: pairs, boss_gaps: [15.6] } } })!;
  for (const snap of [wire, report.telemetry!.rounds[15]]) {
    const dps = buildDpsReadout(snap, 'all', true, null);
    assert.deepEqual([dps.peakDps, dps.model.peakPt.t], bossGap.expected);
    assert.equal(dps.currentDps, null);
    assert.deepEqual(dps.model.samples.map(p => p.t), [6.5, 7.5, 10.5]);
    assert.deepEqual(dps.model.gaps, [{ from: 10.5, to: 15.6 }]);
    snap.timeline.push({ t: 16.6, total: bossGap.burst[1], dps: 100000 });
    assert.equal(buildDpsReadout(snap, 'all', true, null).peakDps, 100000);
  }
  assert.match(renderToStaticMarkup(createElement(BattleReportTelemetry, { report })), /数据缺口.*10\.5.*15\.6/);
});

test('buildDpsAreaChartModel buckets 800-point 10Hz telemetry into dual-layer sustained + pulse envelope without dot clutter', () => {
  // 800 samples at 10Hz from t=7.0s..86.9s (simulating 7s boss walk-in gap + periodic skill bursts + 971,000/s peak @ 71.0s)
  const timeline: Array<{ t: number; dps: number; total: number }> = [];
  let runningTotal = 0;
  for (let i = 0; i < 800; i++) {
    const t = Math.round((7.0 + i * 0.1) * 10) / 10;
    let dps = 210_000 + Math.round(65_000 * Math.sin(i * 0.08));
    // Periodic skill burst windows every ~18s
    if (i % 180 >= 90 && i % 180 <= 112) {
      dps += 260_000;
    }
    if (t === 71.0) {
      dps = 971_000;
    }
    runningTotal += Math.round(dps * 0.1);
    timeline.push({ t, dps, total: runningTotal });
  }

  const model = buildDpsAreaChartModel(timeline);
  assert.equal(model.mode, 'high_freq');
  assert.equal(model.showPointMarkers, false);
  assert.ok(
    model.sustainedPoints.length >= 28 && model.sustainedPoints.length <= 56,
    `expected 28..56 bucketed points, got ${model.sustainedPoints.length}`,
  );
  assert.ok(model.envelopePoints !== null);
  assert.equal(model.envelopePoints.length, model.sustainedPoints.length);
  // The 971,000/s single frame is only 97,100 damage in the strongest 10-frame window.
  assert.equal(model.peakPt.dps, 575_769);
  assert.equal(model.peakPt.t, 71.9);

  // Lead-in anchor smoothly rises from baseline before firstT=7.0s
  assert.ok(model.sustainedPoints[0].t < 7.0 && model.sustainedPoints[0].dps === 0);
  assert.equal(model.envelopePoints[0].dps, 0);

  // Strictly monotonic timestamps & envelope >= sustained everywhere
  for (let i = 0; i < model.sustainedPoints.length; i++) {
    assert.ok(
      model.envelopePoints[i].dps >= model.sustainedPoints[i].dps,
      `envelope[${i}]=${model.envelopePoints[i].dps} must be >= sustained[${i}]=${model.sustainedPoints[i].dps}`,
    );
    assert.equal(model.envelopePoints[i].t, model.sustainedPoints[i].t);
    if (i > 0) {
      assert.ok(
        model.sustainedPoints[i].t > model.sustainedPoints[i - 1].t,
        `timestamps must strictly increase at index ${i}`,
      );
    }
  }
  // Peak envelope vertex locked exactly at (peakPt.t, peakPt.dps)
  assert.equal(
    model.envelopePoints.some(p => p.t === 71.9 && p.dps === 575_769),
    true,
    'pulse envelope must lock the 1s peak vertex',
  );

  // Fallback when total is all 0 still yields valid sustained & envelope >= sustained
  const zeroTotalModel = buildDpsAreaChartModel(timeline.map(p => ({ ...p, total: 0 })), 36);
  assert.equal(zeroTotalModel.mode, 'high_freq');
  assert.ok(zeroTotalModel.sustainedPoints.length >= 28 && zeroTotalModel.sustainedPoints.length <= 56);
  assert.ok(zeroTotalModel.envelopePoints !== null);
  assert.ok(zeroTotalModel.sustainedPoints.some(p => p.dps > 100_000));
  for (let i = 0; i < zeroTotalModel.sustainedPoints.length; i++) {
    assert.ok(zeroTotalModel.envelopePoints[i].dps >= zeroTotalModel.sustainedPoints[i].dps);
  }

  // Sparse timeline (<= 20 pts) preserves raw points without dual envelope
  const sparseModel = buildDpsAreaChartModel([
    { t: 5, dps: 12_000, total: 60_000 },
    { t: 15, dps: 48_000, total: 540_000 },
    { t: 30, dps: 29_000, total: 975_000 },
    { t: 45, dps: 36_000, total: 1_515_000 },
  ]);
  assert.equal(sparseModel.mode, 'sparse');
  assert.equal(sparseModel.envelopePoints, null);
  assert.equal(sparseModel.sustainedPoints.length, 4);
  assert.equal(sparseModel.showPointMarkers, true);

  // Tightly clustered sparse points (< 16px apart) suppress point markers
  const clusteredSparse = buildDpsAreaChartModel(
    Array.from({ length: 12 }, (_, i) => ({ t: 90 + i * 0.1, dps: 10_000 + i * 500, total: (i + 1) * 1000 })),
  );
  assert.equal(clusteredSparse.mode, 'sparse');
  assert.equal(clusteredSparse.showPointMarkers, false);

  // SSR render BattleReportTelemetry with 800-point 10Hz timeline
  const report800 = readBattleReport({
    capture: { match: 910, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
    players: { 1: '测试指挥官', 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    rounds: { 14: { phase: 'boss', boss_hp: 30_000_000 } },
    telemetry: {
      scope: 'coop_boss',
      coverage: 'protocol',
      logic_seconds: 87,
      team_total_damage: 23_229_000,
      operators: [
        { char_id: 'char_1035_wisdel', name: '维什戴尔', seat: 1, on_field: true, total_damage: 14_229_000, active_dps: 163_551, share_ratio: 0.61 },
        { char_id: 'char_4046_ebnhlz', name: '黑键', seat: 1, on_field: true, total_damage: 9_000_000, active_dps: 103_448, share_ratio: 0.39 },
      ],
      timeline,
      rounds: {},
    },
  });

  const html = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: report800 }));
  assert.match(html, /持续秒伤/);
  assert.match(html, /脉冲包络/);
  assert.match(html, /全程均值/);
  assert.match(html, /峰值 57\.6万\/s @ 71\.9s/);
  assert.match(html, /峰值 DPS \(1s窗\)<\/small><strong class="is-cyan">57\.6万\/s/);

  const svgMatch = html.match(/<svg[^>]*aria-label="秒伤趋势曲线图"[\s\S]*?<\/svg>/);
  assert.ok(svgMatch, 'must render DPS trend SVG');
  const dpsSvg = svgMatch[0];

  // Dual-layer gradient definitions and filled area paths
  assert.match(dpsSvg, /<linearGradient[^>]*id="prts-dps-pulse-/);
  assert.match(dpsSvg, /<linearGradient[^>]*id="prts-dps-sustained-/);
  assert.match(dpsSvg, /<path[^>]*fill="url\(#prts-dps-pulse-/);
  assert.match(dpsSvg, /<path[^>]*fill="url\(#prts-dps-sustained-/);

  // Zero dot-flooding: <= 4 <circle elements in DPS trend SVG (dual-ring peak reticle + terminal anchor)
  const circles = dpsSvg.match(/<circle\b/g) ?? [];
  assert.ok(circles.length <= 4, `expected <= 4 <circle elements in 800-pt DPS SVG, got ${circles.length}`);

  // Average & peak text rendered completely and strictly after both area layers (top Z-order)
  assert.match(dpsSvg, /均值 26\.7万\/s/);
  assert.match(dpsSvg, /57\.6万\/s/);
  const sustainedLayerIdx = dpsSvg.indexOf('data-layer="sustained-area"');
  const annotationsLayerIdx = dpsSvg.indexOf('data-layer="annotations"');
  assert.ok(sustainedLayerIdx > 0 && annotationsLayerIdx > sustainedLayerIdx, 'annotations must render after area curves');

  // P1-A conservation: when coop_boss protocol team_total_damage > sum(operators) (2,433.3万 vs 2,149万 over 80.6s),
  // KPI 累计总伤, 全程平均 DPS, DpsAreaChart 均值 (30.2万/s), and CompositionDonut center (2,433.3万) stay 100% consistent!
  const reportUnattr = readBattleReport({
    capture: { match: 911, round: 14, self: 2 },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_4' },
    players: { 1: '一号队员', 2: '测试博士', 3: '三号队员', 4: '异侧四' },
    rounds: { 14: { phase: 'boss', boss_hp: 26_285_550, boss_live_hp: 1_952_213, boss_dealt_hp: 24_333_337 } },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      logic_seconds: 80.6,
      team_total_damage: 24_333_337,
      operators: [
        { char_id: 'char_4145_belone', name: '贝洛内', seat: 4, on_field: true, total_damage: 9_966_000, active_dps: 123_648, share_ratio: 0.41 },
        { char_id: 'char_2', name: '蓝毒', seat: 2, on_field: true, total_damage: 11_524_000, active_dps: 142_978, share_ratio: 0.47 },
      ],
      timeline: timeline.map(p => ({ ...p, total: Math.round(p.total * (24_333_337 / 23_229_000)) })),
      rounds: {},
    },
  });
  const htmlUnattr = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: reportUnattr }));
  assert.match(htmlUnattr, /全程平均 DPS<\/small><strong>30\.2万\/s<\/strong>/);
  assert.match(htmlUnattr, /累计总伤<\/small><strong>2,433\.3万<\/strong>/);
  assert.match(htmlUnattr, /均值 30\.2万\/s/);
  assert.match(htmlUnattr, />2,433\.3万<\/text>/);
  assert.match(htmlUnattr, /干员输出排行 · 已归因 <strong>2,149万<\/strong>/);
});

test('3.1.2: uniequipModuleMap resolves official X/Y/none modules and covenantBonds keeps opCount alongside base/temp stacks', async () => {
  const { formatModuleBadgeLabel, resolveUniequipModule, toWorkshopModuleCode } = await import('../data/uniequipModuleMap');
  const { formatCovenantChipLabel, formatCovenantChipTitle } = await import('./covenantBonds');

  assert.equal(resolveUniequipModule('uniequip_002_irene'), 'Y');
  assert.equal(resolveUniequipModule('uniequip_002_judge'), 'X');
  assert.equal(resolveUniequipModule('uniequip_003_weedy'), 'Y');
  assert.equal(resolveUniequipModule('uniequip_001_irene'), 'none');
  assert.equal(formatModuleBadgeLabel('Y'), 'Y模');
  assert.equal(formatModuleBadgeLabel('X'), 'X模');
  assert.equal(formatModuleBadgeLabel('none'), '');
  assert.equal(toWorkshopModuleCode('Y'), 'Y');
  assert.equal(toWorkshopModuleCode('A'), '');

  const lineups = readSeatLineups({
    1: {
      round: 10,
      shop_level: 5,
      piece_count: 6,
      deployed_count: 6,
      deployed: [],
      bench: [],
      equips: [],
      shop_goods: [],
      squad: [],
      active_bonds: [
        { bond_id: 'siracusaShip', count: 6, base_stacks: 140, temp_stacks: 45, stacks: 185, active: true },
        { bond_id: 'preciShip', count: 4, base_stacks: 0, temp_stacks: 0, stacks: 0, active: true },
      ],
    },
  });
  const covs = computeSeatCovenants(lineups[1], null);
  const siracusa = covs.find(c => c.name === '叙拉古')!;
  const precise = covs.find(c => c.name === '精准')!;
  assert.ok(siracusa);
  assert.equal(siracusa.opCount, 6);
  assert.equal(siracusa.baseStacks, 140);
  assert.equal(siracusa.tempStacks, 45);
  assert.equal(siracusa.stacks, 185);
  assert.equal(formatCovenantChipLabel(siracusa, 'full'), '叙拉古 185层');
  assert.equal(formatCovenantChipLabel(siracusa, 'compact'), '叙拉185层');
  assert.equal(formatCovenantChipLabel(siracusa, 'narrow'), '叙185层');
  assert.match(formatCovenantChipTitle(siracusa), /叙拉古 6人 · 共185层（永久140 \+ 临时45）/);
  assert.equal(formatCovenantChipLabel(precise, 'full'), '精准 4');
  assert.equal(formatCovenantChipLabel(precise, 'narrow'), '精4');
});

test('3.1.2: SeatLineupsStrip binds worn equips, collapses micro-board by default, isolates self vs teammate peak stats, and enriches from squad', () => {
  const report = readBattleReport({
    capture: { match: 930, round: 12, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', stage_id: 'act3autochess_m05' },
    players: { 1: '本机测试席', 2: '队友测试席' },
    rounds: { 12: { phase: 'prep', self_leaks: 0 } },
    lineups: {
      1: {
        round: 12,
        shop_level: 5,
        piece_count: 2,
        deployed_count: 2,
        deployed: [
          {
            inst_id: 101,
            chess_id: 'chess_char_5_01_b',
            char_id: 'char_4009_irene',
            name: '艾丽妮',
            tier: 5,
            is_golden: true,
            equip_ids: [501],
            position: (3 << 16) | 4, // x = 2, y = 2
            pos_meta: [1, 1],
            peak_atk: 5280,
            peak_atk_speed: 145,
            peak_round: 11,
          },
          {
            inst_id: 102,
            chess_id: 'chess_char_5_02_a',
            char_id: 'char_4065_judge',
            name: '斥罪',
            tier: 5,
            is_golden: false,
            equip_ids: [],
            position: (4 << 16) | 5, // x = 3, y = 1
            pos_meta: [2, 3], // summoner-like pos_meta[1]=3 on real char_* operator -> NOT is-device
          },
          {
            inst_id: 103,
            chess_id: 'chess_equip_01',
            char_id: 'trap_1040_acarm040',
            name: '战术地雷',
            tier: 1,
            is_golden: false,
            equip_ids: [],
            position: (5 << 16) | 5, // x = 3, y = 0
            pos_meta: [2, 3], // true trap/device -> dashed is-device marker
          },
        ],
        bench: [],
        equips: [
          { inst_id: 501, identifier: 10, chess_id: '', trap_id: 'trap_1040_acarm040', name: '炎国短刀', tier: 3, is_golden: true, item_type: 'EQUIP' },
          { inst_id: 502, identifier: 11, chess_id: '', trap_id: 'trap_1041_acarm041', name: '维式重锤', tier: 2, is_golden: false, item_type: 'EQUIP' },
        ],
        shop_goods: [],
        squad: [
          { chess_id: 'chess_char_5_01_a', char_id: 'char_4009_irene', name: '艾丽妮', bonds: [], is_banned: false, skill_index: 3, uniequip_id: 'uniequip_002_irene', potential: 5 },
          { chess_id: 'chess_char_5_02_a', char_id: 'char_4065_judge', name: '斥罪', bonds: [], is_banned: false, skill_index: 2, uniequip_id: 'uniequip_002_judge', potential: 3 },
        ],
      },
      2: {
        round: 12,
        shop_level: 5,
        piece_count: 1,
        deployed_count: 1,
        deployed: [
          {
            inst_id: 201,
            chess_id: 'chess_char_5_03_a',
            char_id: 'char_400_weedy',
            name: '温蒂',
            tier: 5,
            is_golden: false,
            equip_ids: [601],
            skill_index: 3,
            uniequip_id: 'uniequip_003_weedy',
            potential: 6,
            peak_atk: 9999, // Even if maliciously present, teammate card must NEVER render self-only stats
          },
        ],
        bench: [],
        equips: [
          { inst_id: 601, identifier: 12, chess_id: '', trap_id: 'trap_1063_acarm063', name: '精准狙击镜', tier: 3, is_golden: false, item_type: 'EQUIP' },
        ],
        shop_goods: [],
        squad: [],
      },
    },
  });

  // Squad fallback enrichment populated deployed unit skillIndex & uniequipId
  assert.equal(report.lineups[1].deployed[0].skillIndex, 3);
  assert.equal(report.lineups[1].deployed[0].uniequipId, 'uniequip_002_irene');

  // Default collapsed: no .d-micro-board rendered; button shows 站位
  const collapsedHtml = renderToStaticMarkup(createElement(SeatLineupsStrip, {
    report,
    lineups: report.lineups,
    solo: false,
  }));
  assert.doesNotMatch(collapsedHtml, /class="d-micro-board"/);
  assert.match(collapsedHtml, />站位<\/span>/);
  assert.match(collapsedHtml, /class="d-op-skill-chip">S3<\/i>/);
  assert.match(collapsedHtml, /class="d-op-mod-chip">Y模<\/i>/);
  assert.match(collapsedHtml, /class="d-op-mod-chip">X模<\/i>/);
  assert.match(collapsedHtml, /炎国短刀★/);
  assert.match(collapsedHtml, /class="d-lineup-label">未穿戴<\/small>[\s\S]*?维式重锤/);
  assert.match(collapsedHtml, /巅峰 5,280/);
  assert.match(collapsedHtml, /\+145速/);
  assert.match(collapsedHtml, /class="d-op-pot-tag">潜能6<\/small>/);

  // Strict teammate data isolation: seat 2 card must NOT contain d-tele-op-stats or fake 0攻 / 9,999
  const seat2Chunk = collapsedHtml.slice(collapsedHtml.indexOf('队友测试席'));
  assert.doesNotMatch(seat2Chunk, /d-tele-op-stats/);
  assert.doesNotMatch(seat2Chunk, /巅峰|9,999|0攻/);
  // Seat 2 has all equips worn -> must NOT render bottom 未穿戴/装备 row
  assert.doesNotMatch(seat2Chunk, /class="d-lineup-label">(?:未穿戴|装备)<\/small>/);

  // Expanded micro tactical board renders bf-05 grid, arrows & dashed device marker
  const expandedHtml = renderToStaticMarkup(createElement(SeatLineupsStrip, {
    report,
    lineups: report.lineups,
    solo: false,
    defaultShowMicroBoard: true,
  }));
  assert.match(expandedHtml, /class="d-micro-board"/);
  assert.match(expandedHtml, />收起站位<\/span>/);
  assert.match(expandedHtml, /d-micro-unit-dir[^>]*>→<\/i>/);
  assert.match(expandedHtml, /is-device/);
});

test('buildSmoothSplinePath enforces strict Fritsch-Carlson monotonicity with zero X-axis undershoot on 0 -> 0 -> N curves', () => {
  const baselineY = 120;
  const values = [0, 0, 0, 45, 45, 180, 180, 320];
  const maxV = 320;
  const plotH = 100;
  const pts = values.map((v, i) => ({
    x: 40 + i * 60,
    y: baselineY - (v / maxV) * plotH,
  }));

  const path = buildSmoothSplinePath(pts);
  assert.ok(path.startsWith('M '));

  const segRegex = /C\s*([-\d.]+),([-\d.]+)\s+([-\d.]+),([-\d.]+)\s+([-\d.]+),([-\d.]+)/g;
  const segs: Array<[number, number, number, number, number, number]> = [];
  let match: RegExpExecArray | null;
  while ((match = segRegex.exec(path)) !== null) {
    segs.push([
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    ]);
  }
  assert.equal(segs.length, pts.length - 1);

  for (let i = 0; i < segs.length; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const [, cp1y, , cp2y, , endY] = segs[i];
    const lo = Math.min(p0.y, p1.y) - 0.15;
    const hi = Math.max(p0.y, p1.y) + 0.15;
    assert.ok(cp1y >= lo && cp1y <= hi, `segment ${i} cp1y=${cp1y} must stay inside [${lo}, ${hi}]`);
    assert.ok(cp2y >= lo && cp2y <= hi, `segment ${i} cp2y=${cp2y} must stay inside [${lo}, ${hi}]`);
    assert.ok(cp1y <= baselineY + 0.05 && cp2y <= baselineY + 0.05, `segment ${i} must never dip below X-axis baseline`);
    assert.ok(Math.abs(endY - p1.y) <= 0.15);

    // Sample cubic Bezier along t in [0, 1] and verify zero undershoot below baselineY
    for (let step = 0; step <= 20; step++) {
      const t = step / 20;
      const omt = 1 - t;
      const y = omt ** 3 * p0.y + 3 * omt ** 2 * t * cp1y + 3 * omt * t ** 2 * cp2y + t ** 3 * p1.y;
      assert.ok(y <= baselineY + 0.05, `segment ${i} t=${t} y=${y} dipped below baselineY=${baselineY}`);
      assert.ok(y >= lo && y <= hi, `segment ${i} t=${t} y=${y} overshot [${lo}, ${hi}]`);
    }
  }
});

test('SeatTelemetryStrip renders 4-state prep badges only during live prep and exits on self phase or archived history', () => {
  const prepReport = readBattleReport({
    capture: { match: 501, round: 5, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '本机一', 2: '队友二', 3: '断线三', 4: '退场四' },
    hp: { 1: 24, 2: 20, 3: 18, 4: 0 },
    eliminated: { 4: 4 },
    player_game_states: { '1': 3, '2': 2, '3': 2, '4': 2 },
    player_conn_states: { '1': 1, '2': 1, '3': 2, '4': 1 },
    rounds: { 5: { phase: 'prep' } },
  });

  // Live prep: 3 alive (seat 4 eliminated), seat 1 ready, seat 3 disconnected -> seat 2 is sole online unready (1/3 -> wait: ready=1, alive=3, unreadyOnline=[2] so soloBottleneck is null because alive-ready=2)
  // Wait: test explicit 3等1 with all 4 alive (3 ready + 1 online unready)
  const threeWaitOne = readBattleReport({
    capture: { match: 502, round: 5, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '本机一', 2: '慢手二', 3: '队友三', 4: '队友四' },
    hp: { 1: 24, 2: 20, 3: 18, 4: 22 },
    player_game_states: { '1': 3, '2': 2, '3': 3, '4': 3 },
    player_conn_states: { '1': 1, '2': 1, '3': 1, '4': 1 },
    rounds: { 5: { phase: 'prep' } },
  });

  const liveHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, {
    report: threeWaitOne,
    focusSeat: 1,
    live: true,
  }));
  assert.match(liveHtml, /准备进度 3\/4 · 2号未准备/);
  assert.match(liveHtml, /data-testid="seat-prep-badge-1"[^>]*data-prep-state="ready"[^>]*>✓ 就绪/);
  assert.match(liveHtml, /data-testid="seat-prep-badge-2"[^>]*data-prep-state="unready_solo"[^>]*>未准备</);
  assert.match(liveHtml, /data-prep-solo="true"/);

  // Disconnected badge overrides unready; eliminated seat shows no prep badge
  const connHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, {
    report: prepReport,
    focusSeat: 1,
    live: true,
  }));
  assert.match(connHtml, /data-testid="seat-prep-badge-3"[^>]*data-prep-state="disconnected"[^>]*>断线中/);
  assert.doesNotMatch(connHtml, /data-testid="seat-prep-badge-4"/);

  // Explicit history replay (live=false) hides all prep badges
  const replayHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, {
    report: threeWaitOne,
    focusSeat: 1,
    live: false,
  }));
  assert.doesNotMatch(replayHtml, /seat-prep-badge|seat-prep-summary/);

  // Archived report in history store also auto-hides prep badges even without explicit live prop
  let store = updateLiveReport({ history: [] }, threeWaitOne, 1, 100);
  store = updateLiveReport(store, null, 1, 110);
  const archivedHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, {
    report: store.history[0].report,
    focusSeat: 1,
  }));
  assert.doesNotMatch(archivedHtml, /seat-prep-badge|seat-prep-summary/);

  // Entering 'self' defense wave immediately hides prep badges
  const selfWaveReport = readBattleReport({
    capture: { match: 502, round: 5, self: 1, phase: 'self' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '本机一', 2: '慢手二', 3: '队友三', 4: '队友四' },
    player_game_states: { '1': 3, '2': 2, '3': 3, '4': 3 },
    player_conn_states: { '1': 1, '2': 1, '3': 1, '4': 1 },
    rounds: { 5: { phase: 'self' } },
  });
  const selfHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, {
    report: selfWaveReport,
    focusSeat: 1,
    live: true,
  }));
  assert.doesNotMatch(selfHtml, /seat-prep-badge|seat-prep-summary/);
});
