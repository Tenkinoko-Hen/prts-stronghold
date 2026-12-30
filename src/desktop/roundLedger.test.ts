// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { vectors } from '../../tests/fixtures/round-ledger-vectors.json';
import { readBattleReport } from './battleReportData';
import { updateLiveReport } from './battleReports';
import { summarizeBattleReport } from './battleReportExport';
import { renderBattleReportHtml } from './battleReportDocument';
import { WaveDetails } from './BattleReportRounds';
import { MobileRoundLedger, RoundLedgerPanel } from './RoundLedgerPanel';
import { ledgerDetail, mergeRoundLedger, readRoundLedger, type RoundEconomy, type RoundLedger } from './roundLedger';

const cssLoader = `export async function load(url, context, next) {
  if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {};' };
  return next(url, context);
}`;
register(`data:text/javascript;base64,${Buffer.from(cssLoader).toString('base64')}`, import.meta.url);

function sample(r = 4, econ: RoundEconomy = {}, band = 'band_amiya', mode = 'mode_single_7'): RoundLedger {
  return { v: 2, mode_id: mode, seat: 1, mid_join: false, strategist_band_id: band, strategist_skill_id: '',
    thrifty_dolls: { normal: 0, gold: 0 },
    rounds: [[r, 'prep', 0, 1, 7, 6, 1, 5, 1, null, [[6, -1, 6]], [], econ]] };
}
const funds = (ledger: RoundLedger) => ledgerDetail(ledger, ledger.rounds[0][0])!.funds;

test('HUD 回合明细：四主题三字号的流水内滚、表头固定、资金栏完整 [electron]', {
  skip: process.platform !== 'win32' || (process.env.PRTS_ELECTRON_TESTS !== '1' && 'electron (run npm run test:electron)'),
}, t => {
  const runElectron = createRequire(import.meta.url)('../../tests/activity-center-ui.test.cjs');
  const css = readFileSync('src/desktop/battleReports.css', 'utf8');
  const panels = [1, 15, 20].map(count => {
    const ledger = sample(5);
    ledger.rounds[0][10] = Array.from({ length: count }, () => [6, -1, 6]);
    return renderToStaticMarkup(createElement(RoundLedgerPanel, { detail: ledgerDetail(ledger, 5), missingLedger: false }));
  });
  runElectron(t, `window.run = () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)} + '* { animation: none !important; box-sizing: border-box; }';
    document.head.append(style);
    document.body.innerHTML = '<div class="d-hud-v2-root"><div class="d-hud-v2-shell is-expanded"><div class="d-hud-v2-card"><div class="d-hud-v2-body"></div></div></div></div>';
    const root = document.querySelector('.d-hud-v2-root');
    const body = document.querySelector('.d-hud-v2-body');
    const rect = el => el.getBoundingClientRect();
    for (const theme of ['endfield','protocol','ursus','closure']) for (const scale of ['sm','md','lg']) {
      root.dataset.theme = document.documentElement.dataset.theme = theme;
      root.dataset.scale = scale;
      for (const width of [535,640]) {
        root.firstChild.style.width = width + 'px';
        let height;
        for (const panel of ${JSON.stringify(panels)}) {
          body.innerHTML = panel;
          const table = body.querySelector('.rl-columns');
          const funds = body.querySelector('.rl-funds');
          const rows = table.firstChild.children;
          const top = rect(funds).top;
          const outer = rect(body.firstChild).height;
          const check = (ok, msg) => { if (!ok) throw Error([theme, scale, width, rows.length, msg].join(' ')); };
          height ??= outer;
          check(outer === height && rect(funds).bottom <= rect(body).bottom && rect(funds).bottom <= innerHeight, 'funds clipped');
          check(funds.textContent.includes('R6 资金') && body.scrollHeight === body.clientHeight, 'body scroll');
          if (rows.length > 5) {
            check(rect(rows[4]).bottom <= rect(table).bottom, 'fourth row clipped');
            table.scrollTop = table.scrollHeight;
            check(table.scrollTop > 0 && rect(funds).top === top, 'scroll');
            for (const head of table.querySelectorAll('.rl-label')) {
              check(Math.abs(rect(head).top - rect(table).top) < 1 && !getComputedStyle(head).backgroundColor.startsWith('rgba'), 'header');
            }
          }
        }
      }
    }
  }; void 0;`);
});

test('native v2 vectors retain all eleven transaction codes, zero observations and same-tick peaks', () => {
  const codes = new Set<number>();
  for (const { expect } of vectors) {
    const ledger = readRoundLedger(expect);
    assert.deepEqual(ledger, expect);
    for (const [n] of ledger!.rounds) {
      for (const tx of ledgerDetail(ledger, n)!.transactions) codes.add(tx.code);
    }
  }
  assert.deepEqual([...codes].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const ledger = readRoundLedger(vectors[0].expect);
  const row = ledgerDetail(ledger, 1)!;
  assert.deepEqual([row.start, row.end, row.net, row.spent, row.upgradeCost, row.refreshCost], [8, 0, -8, 12, 7, 1]);
  const tx = row.transactions;
  assert.deepEqual([tx[0].option, tx[1].locked], [2, 1]);
  assert.deepEqual(tx.slice(0, 2).map(t => [t.delta, t.balance]), [[null, null], [null, null]]);
  assert.deepEqual([tx[2].id, tx[3].kind, tx[4].kind, tx[5].target, tx[6].consumed, tx[7].gold, tx[8].delta],
    [158, 'equip', 'op', '空弦', true, true, 1]);
  assert.deepEqual(tx.slice(-3).map(t => [t.delta, t.balance]), [[0, 8], [-1, 7], [-7, 0]]);
  assert.deepEqual(row.bonds.map(b => [b.name, b.delta, b.peak, b.parts]),
    [['远见', 10, 60, '永久 50 + 临时 10'], ['精准', -5, 0, '永久 0 + 临时 0']]);
  assert.equal(row.funds.summary, '已到账 0');
  assert.equal(ledgerDetail(ledger, 2)!.econ.mlynar, 0);
  assert.equal(ledgerDetail(ledger, 3)!.net, null);
  assert.equal(ledgerDetail(ledger, 4), null);
  const zeros = ledgerDetail(readRoundLedger(vectors.at(-1)!.expect), 1)!;
  assert.deepEqual(zeros.econ, { mlynar: 0, vision_start: 0, vision_open: 0 });
  assert.equal(zeros.transactions[0].kind, 'equip');
  assert.equal(zeros.transactions[1].gold, null);
  assert.equal(zeros.transactions[2].level, 3);
  assert.equal(zeros.funds.total, 5);
  assert.equal(funds(sample(1, {}, 'band_mlynar')).total, null);
});

test('F-02P/F-02C/E-01D: 休整即时到账仅记一次，PREP_FIN 跨档计入下轮', () => {
  const script = 'import json; from tests.test_windows_battle_report import replay_prep_ledger; '
    + 'print(json.dumps([replay_prep_ledger(n) for n in (9,11,14)]))';
  const captures = JSON.parse(execFileSync('python', ['-B', '-c', script], { encoding: 'utf8' }));
  for (const [i, round] of [9, 11, 14].entries()) {
    const ledger = readRoundLedger(captures[i])!;
    const detail = ledgerDetail(ledger, round)!;
    assert.equal(detail.funds.total ?? detail.funds.minTotal, [15, 14, 13][i]);
    assert.equal(detail.funds.sources.includes('远见 +2'), round === 14);
    if (round === 14) continue;
    assert.equal(detail.bonds[0].delta, 6);
    assert.equal(detail.transactions.reduce((sum, t) => sum + (t.delta ?? 0), 0), detail.net);
    const report = readBattleReport({ capture: { match: 1, round, phase: 'self', self: 1 }, players: { 1: '' },
      rounds: { [round]: { phase: 'self' } }, round_ledger: ledger });
    const html = renderBattleReportHtml(summarizeBattleReport({ label: '测试', seenAt: 1000 }, report, true, new Date(2000)), '');
    assert.match(html, /休整到账<\/span><b>\+2<\/b><b>13<\/b>/);
    assert.doesNotMatch(html, /远见 \+2/);
    assert.match(renderToStaticMarkup(createElement(RoundLedgerPanel, { detail, missingLedger: false })), /休整到账/);
  }
  const prior = { ...sample(), segment: 'before' };
  const next = { ...sample(), segment: 'after', mid_join: true };
  next.rounds[0][4] = null;
  next.rounds[0][5] = 4;
  next.rounds[0][10] = [[12, -2, 4]];
  const joined = ledgerDetail(mergeRoundLedger(prior, readRoundLedger(next)), 4)!;
  assert.deepEqual(joined.transactions.map(t => [t.label, t.delta]), [['刷新', -1], ['休整变动', -2]]);
  assert.equal(readRoundLedger({ ...next, rounds: [[...next.rounds[0].slice(0, 10), [[12, 2]], [], {}]] }), undefined);
});

test('only verified modes project a next round; strategist overrides and live interest use this balance', () => {
  for (const mode of ['mode_single_7', 'mode_single_9', 'mode_single_15', 'mode_multi_normal', 'mode_multi_hard', 'mode_multi_abyss']) {
    assert.deepEqual([1, 7, 14, 15].map(r => funds(sample(r, {}, undefined, mode)).total), [5, 11, 11, null]);
  }
  assert.deepEqual([1, 5, 8, 9].map(r => funds(sample(r, {}, undefined, 'mode_single_funny')).total), [7, 11, 11, null]);
  assert.deepEqual([1, 2, 3, 4].map(r => funds(sample(r, {}, undefined, 'mode_training_2')).total), [9, 10, 10, null]);
  assert.deepEqual([1, 2, 3].map(r => funds(sample(r, {}, 'band_lmlee')).total), [0, 15, 7]);
  const live = sample(4, {}, 'band_cannot');
  for (const [balance, expected] of [[5, 14], [4, 12], [0, 8], [null, null]]) {
    live.rounds[0][5] = balance;
    assert.equal(funds(live).total, expected);
  }
  const noBand = sample(4, {}, '');
  assert.equal(funds(noBand).total, null);
  noBand.rounds[0][5] = 0;
  assert.equal(funds(noBand).total, 8);
  noBand.rounds[0][0] = 2;
  assert.equal(funds(noBand).total, null);
});

test('F-02: spendable balance, interest and removable vision tiers are not guaranteed before combat', () => {
  const ledger = sample(4, {}, 'band_cannot');
  const row = ledger.rounds[0];
  row[5] = 5;
  assert.equal(funds(ledger).total, 14);
  row[12].bounties = [{ inst: 4, enemy_id: 'a', coin: 2, status: 'pending' }];
  for (const stage of ['prep', 'special_prep', 'self', 'settle']) {
    row[1] = stage;
    assert.equal(funds(ledger).value, stage.endsWith('prep') ? '至少 8' : '至少 14');
  }
  Object.assign(row[12], { vision_active: true, vision_start: 9, vision_open: 21 });
  row[1] = 'prep';
  assert.equal(funds(ledger).minTotal, 8);
  row[1] = 'self';
  row[2] = 1;
  assert.equal(funds(ledger).minTotal, 18);
  row[5] = 0;
  row[12].vision_active = false;
  row[12].bounties[0].status = 'escaped';
  assert.equal(funds(ledger).total, 8);
});

test('confirmed sources survive uncertainty; special prep does not double count the previous Mlynar counter', () => {
  const ledger = sample(4, { mlynar: 2, greed_normal: 1, greed_gold: 2, sold_next_1: 2, sold_next_2: 1,
    bounties: [{ inst: 1, enemy_id: 'a', coin: 3, status: 'confirmed' }, { inst: 2, enemy_id: 'b', coin: 4, status: 'escaped' }] });
  assert.equal(funds(ledger).total, 27);
  assert.deepEqual(funds(ledger).sources, ['基础 8', '玛恩纳 +2', '见钱眼开玩偶 +10', '出售返利 +4', '悬赏击破 +3', '悬赏已逃逸']);
  ledger.rounds[0][1] = 'special_prep';
  assert.equal(funds(ledger).total, 25);
  ledger.rounds[0][12].bounties!.push({ inst: null, enemy_id: 'c', coin: 2, status: 'pending' });
  assert.equal(funds(ledger).total, null);
  assert.equal(funds(ledger).minTotal, 25);
  assert.ok(funds(ledger).sources.includes('悬赏 2 待结算'));
  assert.ok(funds(ledger).sources.includes('悬赏击破 +3'));
});

test('自动叠层不依赖远见激活；仅叠加已确认分项，不猜玩偶、悬赏或缺报的计数', () => {
  for (const econ of [
    { vision_auto_stacker: true }, { vision_auto_stacker: true, vision_active: false },
    { vision_active: true, vision_auto_stacker: true, vision_start: 0, vision_open: 0 },
    { vision_active: true }, { vision_combat_crossed: true },
    { thrifty_normal: 1 }, { thrifty_gold: 1 }, { lee_normal: true }, { lee_gold: true },
    { bounties: [{ inst: null, enemy_id: 'e', coin: 2, status: 'pending' as const }] },
  ]) {
    const f = funds(sample(12, econ));
    assert.deepEqual([f.total, f.minTotal, f.value, f.summary], [null, 11, '至少 11', '合计 至少 11']);
  }
  assert.equal(funds(sample(12, {}, 'band_mlynar')).minTotal, 11);
  assert.equal(funds(sample(12, { mlynar: 0 }, 'band_mlynar')).minTotal, null);
  const r6 = sample(6, { vision_auto_stacker: true, vision_active: false, mlynar: 2 }, 'band_mlynar');
  assert.equal(funds(r6).total, null);
  assert.equal(funds(r6).minTotal, 12);
  r6.rounds[0][9] = 12;
  assert.equal(funds(r6).value, '已到账 12');
  assert.equal(funds(r6).minTotal, null);
  assert.doesNotMatch(funds(r6).sources.join(), /待结算/);
});

test('缺余额、未知奖励和中途接入不能把非负待定项变成可证下界', () => {
  const base = sample(8, { vision_auto_stacker: true });
  for (const ledger of [{ ...base, mid_join: true }, { ...base, mode_id: 'mode_single_99' },
    { ...base, strategist_band_id: '' }, sample(8, { unknown_bonus: true, lee_normal: true })]) {
    assert.deepEqual([funds(ledger).value, funds(ledger).minTotal], ['—', null]);
  }
  for (const i of [4, 5] as const) {
    const ledger = structuredClone(base);
    ledger.rounds[0][i] = null;
    assert.equal(funds(ledger).summary, '合计 —');
  }
});

test('vision counts crossed tens, not temporary peaks; unsettled stackers and conditional bonuses withhold the total', () => {
  const ledger = sample(4, { vision_active: true, vision_start: 9, vision_open: 21 });
  assert.equal(funds(ledger).total, null);
  assert.ok(funds(ledger).sources.includes('远见 +4'));
  ledger.rounds[0][1] = 'self';
  ledger.rounds[0][2] = 1;
  ledger.rounds[0][11] = [['visiShip', 9, 21, 60, 21, 39]];
  assert.equal(funds(ledger).total, 12);
  ledger.rounds[0][12].vision_auto_stacker = true;
  assert.equal(funds(ledger).total, null);
  assert.ok(funds(ledger).sources.includes('远见 +4'));
  for (const econ of [{ vision_active: true, vision_start: 0 }, { vision_active: true, vision_open: 0 },
    { thrifty_gold: 1 }, { thrifty_normal: 1 }, { lee_normal: true }, { lee_gold: true }, { unknown_bonus: true }]) {
    ledger.rounds[0][12] = { ...econ, greed_gold: 1 };
    assert.equal(funds(ledger).total, null);
    assert.ok(funds(ledger).sources.includes('见钱眼开玩偶 +4'));
  }
  assert.match(funds(sample(4, { thrifty_gold: 1 })).sources.join(), /已激活.*待实测核验/);
});

test('unknown mode, mid-join, elimination, incomplete observations and old or damaged packets never invent funds', () => {
  const ledger = sample(4, { mlynar: 1 });
  for (const input of [{ ...ledger, mid_join: true }, { ...ledger, mode_id: 'mode_single_99' }]) {
    assert.equal(funds(input).summary, '合计 —');
    assert.ok(funds(input).sources.includes('玛恩纳 +1'));
  }
  for (const alive of [0, null] as const) {
    ledger.rounds[0][3] = alive;
    assert.equal(funds(ledger).total, null);
  }
  ledger.rounds[0][3] = 1;
  ledger.rounds[0][4] = null;
  assert.equal(funds(ledger).total, null);
  for (const raw of [null, {}, { ...ledger, v: 1 }, { ...ledger, rounds: [[4]] }]) {
    assert.equal(readRoundLedger(raw), undefined);
  }
  assert.equal(readRoundLedger({ ...ledger, rounds: [] })?.v, 2);
  assert.deepEqual(readRoundLedger({ ...ledger, seat: null })?.rounds, []);
  assert.equal(ledgerDetail(undefined, 4), null);
});

test('跨进程按余额接点拼接一次，保留同价连买和原始开场，不补猜断点', () => {
  const first = sample();
  first.segment = 'first';
  first.rounds[0][5] = 5;
  first.rounds[0][6] = 2;
  first.rounds[0][10] = [[1, -2, 5, 240, '陨星', 0]];
  const next = sample();
  next.segment = 'next';
  next.mid_join = true;
  next.rounds[0][4] = null;
  next.rounds[0][5] = 4;
  next.rounds[0][6] = 3;
  next.rounds[0][10] = [[6, -1, 4]];
  const baseline = structuredClone(next);
  baseline.rounds[0][5] = 5;
  baseline.rounds[0][6] = 2;
  baseline.rounds[0][10] = [];
  const partial = mergeRoundLedger(first, structuredClone(next))!;
  assert.deepEqual(mergeRoundLedger(mergeRoundLedger(first, baseline), next), partial);
  next.rounds[0][10].push([1, -2, 2, 196, '夏栎', 0], [6, -1, 1], [7, 0, 1], [7, 0, 1]);
  next.rounds[0][5] = 1;
  next.rounds[0][6] = 6;
  const merged = mergeRoundLedger(partial, next)!;
  assert.equal(merged.mid_join, false);
  assert.deepEqual(merged.rounds[0].slice(4, 7), [7, 1, 6]);
  assert.deepEqual(merged.rounds[0][10].map(tx => tx[2]), [5, 4, 2, 1, 1, 1]);
  assert.deepEqual(mergeRoundLedger(structuredClone(merged), next), merged);
  const gap = structuredClone(next);
  gap.rounds[0][10].shift();
  const incomplete = mergeRoundLedger(first, gap)!;
  assert.equal(ledgerDetail(incomplete, 4)?.gapAt, 1);
  assert.deepEqual(incomplete.rounds[0][10].map(tx => tx[2]), [5, 2, 1, 1, 1]);
  assert.equal(funds(incomplete).total, null);
  assert.equal(funds(incomplete).minTotal, null);
  assert.equal(funds(incomplete).value, '—');
  assert.deepEqual(mergeRoundLedger(incomplete, gap), incomplete);
});

test('same-match stale packets cannot erase tx/receipt, later corrections apply, new match clears the ledger', () => {
  const raw = (match: number, ledger?: unknown) => readBattleReport({
    capture: { match, round: 4, phase: 'prep', self: 1 }, players: { 1: '' }, rounds: { 4: { phase: 'prep' } }, round_ledger: ledger,
  });
  const initial = sample();
  initial.rounds[0][9] = 0;
  let state = updateLiveReport({ history: [] }, raw(1, initial), 1, 100);
  for (const older of [undefined, { ...initial, rounds: [] }, sample(3), sample()]) {
    state = updateLiveReport(state, raw(1, older), 1, 110);
    assert.deepEqual(state.live!.report.roundLedger, initial);
  }
  const correction = structuredClone(initial);
  correction.rounds[0][12].mlynar = 0;
  state = updateLiveReport(state, raw(1, correction), 1, 120);
  assert.deepEqual(state.live!.report.roundLedger, correction);
  state = updateLiveReport(state, raw(2), 1, 130);
  assert.equal(state.live!.report.roundLedger, undefined);
});

test('淘汰、未知存活与终局不再预测，下轮实收包括零仍可复核', () => {
  for (const [stage, alive] of [['end', 1], ['settle', 0], ['prep', null]] as const) {
    const ledger = sample(4, { greed_gold: 1 }, 'band_cannot');
    ledger.rounds[0][1] = stage;
    ledger.rounds[0][3] = alive;
    assert.equal(funds(ledger).total, null);
    assert.equal(funds(ledger).minTotal, null);
    assert.deepEqual(funds(ledger).sources, []);
    ledger.rounds[0][9] = 0;
    assert.equal(funds(ledger).summary, '已到账 0');
  }
});

test('永久远见战中跨档不改开战值，临时峰值不触发跨档，实收优先', () => {
  const ledger = sample(4, { vision_active: true, vision_start: 0, vision_open: 9 });
  const row = ledger.rounds[0];
  row[1] = 'self';
  row[2] = 1;
  row[11] = [['visiShip', 0, 9, 17, 9, 8]];
  assert.equal(funds(ledger).total, 8);
  row[12].vision_combat_crossed = true;
  const crossed = readRoundLedger(ledger)!;
  assert.equal(funds(crossed).total, null);
  assert.deepEqual(funds(crossed).sources, ['基础 8', '远见战中跨档 · 待结算']);
  const partial = structuredClone(ledger);
  partial.rounds[0][12] = { vision_open: 9 };
  assert.equal(funds(mergeRoundLedger(crossed, partial)!).total, null);
  row[9] = 10;
  assert.equal(funds(ledger).summary, '已到账 10');
});

test('缺峰值的稀疏逃逸帧仍修正悬赏，同时保留余额、实收、流水与同刻峰值', () => {
  const bounty = { inst: 900, enemy_id: 'e', coin: 2, status: 'confirmed' } as const;
  const original = sample(4, { bounties: [bounty] });
  const row = original.rounds[0];
  row[1] = 'self';
  row[2] = 1;
  row[11] = [['visiShip', 0, 7, 15, 7, 8], ['preciShip', 1, 0, 4, 4, 0]];
  const sparse = structuredClone(original);
  const next = sparse.rounds[0];
  next[4] = next[5] = null;
  next[9] = 0;
  next[10] = [];
  next[11] = [['visiShip', null, 7]];
  next[12] = { bounties: [{ ...bounty, status: 'escaped' }] };
  const merged = mergeRoundLedger(original, sparse)!;
  assert.equal(funds(merged).total, 8);
  assert.equal(funds(merged).summary, '已到账 0');
  assert.deepEqual(merged.rounds[0].slice(4, 9), row.slice(4, 9));
  assert.deepEqual(merged.rounds[0].slice(10, 12), row.slice(10, 12));
  const gap = structuredClone(sparse);
  gap.rounds[0][12] = { unknown_bonus: true };
  const replay = mergeRoundLedger(mergeRoundLedger(merged, gap), original)!;
  assert.equal(replay.rounds[0][12].bounties?.[0].status, 'escaped');
  assert.equal(funds(replay).total, null);
});

test('同阶段缺库存标记保留条件收益，真实出售或完整开战帧允许更新', () => {
  for (const flag of ['lee_normal', 'lee_gold', 'vision_auto_stacker'] as const) {
    const original = sample(4, { [flag]: true, vision_active: true, vision_open: 10, vision_start: 0 });
    const sparse = sample(4, { vision_open: 10 });
    for (const ledger of [original, sparse]) {
      ledger.rounds[0][1] = 'self';
      ledger.rounds[0][2] = 1;
    }
    const merged = mergeRoundLedger(original, sparse)!;
    assert.equal(merged.rounds[0][12][flag], true);
    assert.equal(funds(merged).total, null);
  }
  const initial = sample(4, { lee_normal: true });
  const sold = sample();
  sold.rounds[0][10].push([4, 1, 7, 192, '老鲤', 0]);
  sold.rounds[0][5] = 7;
  assert.equal(funds(mergeRoundLedger(initial, sold)!).total, 8);
  const fight = sample();
  fight.rounds[0][1] = 'self';
  fight.rounds[0][2] = 1;
  assert.equal(funds(mergeRoundLedger(initial, fight)!).total, 8);
});

test('same-length late packets retain the observed peak and settlement; escape and explicit zero override a kill', () => {
  const older = sample(4, { mlynar: 2, bounties: [{ inst: 8, enemy_id: 'e', coin: 2, status: 'confirmed' }] });
  const row = older.rounds[0];
  row[1] = 'self';
  row[2] = 1;
  row[11] = [['visiShip', 0, 7, 15, 7, 8]];
  const partial = structuredClone(older);
  partial.rounds[0][12] = {};
  assert.deepEqual(mergeRoundLedger(older, partial), older);
  partial.rounds[0][11] = [['visiShip', 0, 7]];
  assert.deepEqual(mergeRoundLedger(older, partial), older);
  const escaped = structuredClone(older);
  escaped.rounds[0][12] = { mlynar: 0, bounties: [{ inst: 8, enemy_id: 'e', coin: 2, status: 'escaped' }] };
  assert.deepEqual(mergeRoundLedger(older, escaped), escaped);
  assert.equal(funds(mergeRoundLedger(older, escaped)!).total, 8);
});

test('an older sparse frame cannot turn pending funds into a known total or revive a discarded prep candidate', () => {
  const candidate = { inst: null, enemy_id: 'e', coin: 2, status: 'pending' } as const;
  const instantiated = { ...candidate, inst: 707 };
  const vision = { vision_active: true, vision_start: 0, vision_open: 10 };
  for (const econ of [{ bounties: [candidate] }, { bounties: [instantiated] }, { unknown_bonus: true }, vision]) {
    const original = sample(4, econ);
    const merged = mergeRoundLedger(original, sample())!;
    assert.deepEqual(funds(merged), funds(original));
    assert.equal(funds(merged).total, null);
  }
  const combat = sample();
  combat.rounds[0][1] = 'self';
  combat.rounds[0][2] = 1;
  const atStart = (econ: RoundEconomy) => funds(mergeRoundLedger(sample(4, econ), combat)!);
  assert.equal(atStart({ bounties: [candidate] }).total, 8);
  assert.equal(atStart({ bounties: [instantiated] }).total, null);
  assert.equal(atStart(vision).total, null);
  combat.rounds[0][12] = { vision_open: 0, vision_start: 0, bounties: [{ ...instantiated, status: 'confirmed' }] };
  assert.equal(atStart({ ...vision, bounties: [candidate] }).total, 10);
});

test('HUD、移动明细和双导出同显至少与实收；末轮只保留明细，未知模式不判末轮', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const render = (ledger: RoundLedger) => {
    const round = ledger.rounds[0][0];
    const raw = { capture: { match: 7, round, self: 1, phase: 'prep' }, players: { 1: '' },
      battle_config: { mode_id: ledger.mode_id }, rounds: { [round]: { phase: 'prep' } }, round_ledger: ledger };
    const hud = renderToStaticMarkup(createElement(HudStripApp, {
      previewState: { open: true, locked: false, leftMode: 'auto', shortcut: '', status: 'listening', report: raw,
        guide: { round, compTitle: '', paceTip: '', suggestedOperators: [] } },
      ribbonV2: true, initialExpanded: true, initialRibbonTab: 'ledger',
    }));
    const mobile = renderToStaticMarkup(createElement(MobileRoundLedger, { capture: raw, round }));
    const doc = renderBattleReportHtml(summarizeBattleReport({ label: '测试', seenAt: 1000 }, readBattleReport(raw), true, new Date(2000)), '');
    return [hud, mobile, doc];
  };
  const r6 = sample(6, { mlynar: 2, vision_auto_stacker: true }, 'band_mlynar');
  const markup = render(r6);
  assert.match(markup[0], /下轮资金 <\/span><b>至少 12<\/b>/);
  for (const html of markup) assert.match(html, /合计 至少 12/);
  const gap = sample();
  gap.joined = { round: 4, prefix: 1, gap: true };
  for (const html of render(gap)) {
    assert.equal(html.split('部分流水未采集').length, 2);
    assert.match(html, /刷新.*部分流水未采集/s);
  }
  gap.rounds[0][10].push([1, -2, 4, 240, '陨星', 0]);
  for (const html of render(gap)) assert.match(html, /刷新.*部分流水未采集.*购买干员 陨星/s);
  const empty = sample(4, { gap_at: 0, unknown_bonus: true });
  empty.rounds[0][10] = [];
  for (const html of render(empty)) assert.match(html, /部分流水未采集/);
  for (const [mode, r] of [['mode_single_funny', 9], ['mode_training_2', 4], ['mode_multi_normal', 15], ['mode_single_20', 15],
    ['mode_multi_funny', 14], ['mode_single_1', 14], ['mode_single_2', 14], ['mode_single_3', 14], ['mode_single_4', 14]] as const) {
    const last = sample(r, {}, undefined, mode);
    const output = render(last);
    assert.match(output[0], /data-testid="hud-v2-funds"[^>]*>回合明细</);
    for (const html of output) {
      assert.match(html, /休整开场/);
      assert.doesNotMatch(html, /下轮资金|R(?:5|10|15|16|null) 资金/);
    }
    last.rounds[0][9] = 0;
    for (const html of render(last)) assert.match(html, /已到账 0/);
  }
  assert.equal(funds(sample(15, {}, undefined, 'mode_single_99')).next, 16);
  assert.equal(funds(sample(14)).next, 15);
  assert.equal(funds(sample(14)).value, '11');
});

test('HUD, single-round report, Android, HTML and the PNG source document agree without leaking into cumulative views', async () => {
  const { default: HudStripApp, resolveHudV2EffectiveTab } = await import('./HudStripApp');
  assert.equal(resolveHudV2EffectiveTab('stacks', false), 'round');
  assert.equal(resolveHudV2EffectiveTab('stacks', true), 'intel');
  const ledger = sample(4, { greed_normal: 1 }, 'band_cannot');
  ledger.rounds[0][11] = [['visiShip', 0, 4]];
  ledger.rounds[0][10].push([1, -1, 5, 1, '<甲&乙>', 1]);
  const raw = { capture: { match: 7, round: 4, self: 1, phase: 'prep' }, players: { 1: '' }, battle_config: { mode_id: ledger.mode_id },
    rounds: { 4: { phase: 'prep' } }, round_ledger: ledger };
  const report = readBattleReport(raw);
  const renderHud = (expanded: boolean, report: unknown) => renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { open: true, locked: false, leftMode: 'auto', shortcut: '', status: 'listening', report,
      guide: { round: 4, compTitle: '', paceTip: '', suggestedOperators: [] } },
    ribbonV2: true, initialExpanded: expanded, initialRibbonTab: 'ledger',
  }));
  const hud = renderHud(true, raw);
  for (const html of [hud, renderHud(false, raw)]) assert.match(html, /下轮资金 <\/span><b>17<\/b>/);
  assert.match(renderHud(true, { ...raw, round_ledger: undefined }), /未采集本局回合明细（需新版底壳）/);
  const pending = { ...raw, capture: { ...raw.capture, self: null },
    round_ledger: { ...ledger, seat: null, mid_join: true, rounds: [] } };
  const pendingReport = readBattleReport(pending);
  for (const markup of [renderHud(true, pending),
    renderToStaticMarkup(createElement(WaveDetails, { report: pendingReport, round: 4 })),
    renderToStaticMarkup(createElement(MobileRoundLedger, { capture: pending, round: 4 }))]) {
    assert.match(markup, /中途接入，待确认本席/);
    assert.doesNotMatch(markup, /需新版底壳/);
  }
  const standbyHud = renderHud(true, null);
  assert.match(standbyHud, /等待对局开始，进局后自动记录回合明细/);
  assert.doesNotMatch(standbyHud, /需新版底壳/);
  const preRoundHud = renderHud(true, {
    capture: { match: 7, round: 0, self: 1, phase: 'loading' },
    players: { 1: '' },
    battle_config: { mode_id: ledger.mode_id, banned_covenants: ['visiShip'] },
    rounds: {},
    round_ledger: { v: 2, seat: null, mode_id: ledger.mode_id, strategist_band_id: '', strategist_skill_id: '', mid_join: true, rounds: [] },
  });
  assert.match(preRoundHud, /等待第 1 回合休整开始/);
  assert.doesNotMatch(preRoundHud, /需新版底壳/);
  assert.equal(renderToStaticMarkup(createElement(MobileRoundLedger, {
    capture: { round: 0, round_ledger: { v: 2, seat: null, rounds: [] } },
    round: 1,
  })), '');
  const emptyNewMobile = renderToStaticMarkup(createElement(MobileRoundLedger, {
    capture: { round: 1, round_ledger: { v: 2, seat: null, rounds: [] } },
    round: 1,
  }));
  assert.match(emptyNewMobile, /等待本回合明细采集/);
  assert.doesNotMatch(emptyNewMobile, /需新版底壳/);
  const wave = (round: number | 'all') => renderToStaticMarkup(createElement(WaveDetails, { report, round }));
  const mobile = (round: number) => renderToStaticMarkup(createElement(MobileRoundLedger, { capture: raw, round }));
  const summary = summarizeBattleReport({ label: '测试', seenAt: 1000 }, report, true, new Date(2000));
  const doc = renderBattleReportHtml(summary, '');
  for (const html of [hud, wave(4), mobile(4), doc]) {
    assert.match(html, /合计 17/);
    assert.match(html, /见钱眼开玩偶 \+2/);
    assert.match(html, /&lt;甲&amp;乙&gt; ★/);
    assert.doesNotMatch(html, /<甲&乙>/);
  }
  assert.doesNotMatch(wave('all') + mobile(0), /资金与叠层/);
  assert.match(mobile(3), /未采集本回合明细/);
});
