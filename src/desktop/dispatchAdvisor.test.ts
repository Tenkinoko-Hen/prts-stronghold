import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import test from 'node:test';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { applyRuntimeSeasonPatch, buildSeasonCatalog, getActiveSeasonCatalog, subscribeSeasonCatalog } from '../data/seasonCatalog';
import { readBattleReport, type BattleReport } from './battleReportData';
import type { HudOverlayAction } from './battleReports';
import { buildHudDemoPreview } from './demo/hudDemoFixture';
import {
  blockedByBonds, buildDispatch, carrierLocation, describeRoute, dispatchEquipment, INITIAL_SELECTION,
  manualScenario, minimumBans, PHONE_BOT, readDispatchSnapshot,
  type DispatchContext, type DispatchRules, type Operator,
} from './dispatchAdvisor';
import { dispatchFeed, HUD_DISPATCH_PREFIX, openHudDispatch, parseHudDispatch } from './hudCommandBridge';

register(`data:text/javascript,${encodeURIComponent(`
  export async function load(url, context, next) {
    if (/\\.(css|webp|png)$/.test(url)) return { format: 'module', shortCircuit: true, source: 'export default "";' };
    return next(url, context);
  }
`)}`, import.meta.url);
const { default: Main, useDispatch, useDispatchMatch, Results, RosterEmpty } = await import('./DispatchAdvisorView');
const { default: HudPanel } = await import('./HudDispatchPanel');
const { default: HudStrip, HUD_V2_TABS_FULL, resolveHudV2EffectiveTab } = await import('./HudStripApp');
const { PactEncyclopediaHub } = await import('../components/PactEncyclopediaHub');

const catalog = getActiveSeasonCatalog();
const op = (name: string) => catalog.operatorByName.get(name)!;
const names = (rows: Operator[]) => rows.map(o => o.name);
const rules: DispatchRules = { ...INITIAL_SELECTION, exclude: false, coreFirst: false };
const find = { forward: false, pick: '夜莺' };
function piece(name: string, inst_id: number, chess_id = '') {
  return { name, inst_id, char_id: op(name).charId, tier: op(name).tier, chess_id, is_golden: false };
}
function fixture() {
  const raw = buildHudDemoPreview('leak_r8')!.previewState.report as Record<string, any>;
  raw.battle_config = { ...raw.battle_config, banned_bonds: [], banned_operators: [], banned_char_ids: [],
    raw_banned_units: [], bans_confirmed: true };
  raw.raw_banned_units = [];
  Object.assign(raw.lineups[1], {
    deployed: [piece('镜匠', 1), piece('初雪', 2)], bench: [piece('流明', 3)],
    squad: [piece('空弦', 4)], shop_goods: [piece('拜松', 5)], piece_count: 3, deployed_count: 2,
  });
  raw.lineups[2].deployed = [piece('夜莺', 6)];
  return raw;
}
function context(raw = fixture()): DispatchContext {
  return { catalog, raw, report: readBattleReport(raw, { assumeCurrentSeason: true }),
    targets: [{ kind: 'operator', name: '夜莺', id: op('夜莺').charId, tier: 4, mode: 'key' }] };
}
function live(patch: Partial<DispatchRules> = {}, ctx = context()) {
  return buildDispatch(ctx.catalog, readDispatchSnapshot(ctx), { ...rules, ...patch }, true);
}
function manual(pick: string, level: number, patch: Partial<DispatchRules> = {}) {
  return buildDispatch(catalog, { ...manualScenario(), level }, { ...rules, forward: false, pick, ...patch }, false);
}

test('本人四本正反查同池，排除队友、货架和预设；寻呼占位与升本影响', () => {
  const model = live(find);
  assert.deepEqual(model.carriers.map(r => r.op.name), ['镜匠', '初雪', '流明']);
  assert.deepEqual(model.routes.map(r => r.op.name), ['镜匠']);
  assert.deepEqual(names(model.route!.choices), ['镜匠', '初雪', '夜莺']);
  assert.deepEqual(live({ pick: '镜匠' }).route!.choices, model.route!.choices);
  assert.deepEqual(names(live({ ...find, exclude: true }).route!.choices), ['初雪', '夜莺']);
  assert.deepEqual(model.forecast, [null, null, null, 3, 5, 8]);
  assert.match(describeRoute(model.route!, model.rules, 4, model.forecast[4]).note, /3 → 5/);
  assert.ok(model.wanted.has('夜莺'));
  assert.equal(live({ ...find, pick: '空弦' }).routes.length, 0);
  const raw = fixture();
  raw.shop_levels = { 1: 5, 2: 6 };
  assert.equal(live(find, context(raw)).route!.choices.length, 5);
});

test('同实例去重后同名合并，场上与备战位置、数量准确', () => {
  const raw = fixture();
  raw.lineups[1].bench.push(piece('镜匠', 1));
  assert.equal(carrierLocation(live({}, context(raw)).carriers[0]), '场上');
  raw.lineups[1].bench.push(piece('镜匠', 7));
  const model = live({}, context(raw));
  assert.equal(model.carriers.length, 3);
  assert.equal(carrierLocation(model.carriers[0]), '场上+备战 ×2');
  assert.equal(carrierLocation(model.carriers[2]), '备战');
});

test('四本镜匠反查自身：主窗和 HUD 先提示同名不确定，不建议抢升本前使用', () => {
  const model = live({ forward: false, pick: '镜匠', source: '镜匠' });
  assert.equal(model.target, model.route!.source);
  assert.deepEqual(model.forecast.slice(3, 5), [3, 5]);
  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(createElement(Results, { model, compact, update() {} }));
    assert.match(html, /同名返回机制待实局确认/);
    assert.doesNotMatch(html, /先用再升本|3 → 5/);
  }
});

test('搜索空态区分超阶和禁选，只有手动推演可升本', () => {
  const render = (model: ReturnType<typeof manual>, term: string) => renderToStaticMarkup(createElement(RosterEmpty,
    { model, term, forward: false, filter: '全部', changeLevel() {} }));
  assert.match(render(manual('', 4), 'zhuhuang'), /烛煌为 6 阶[\s\S]*升至 6 本/);
  assert.doesNotMatch(render(live(find), '烛煌'), /升至/);
  const raw = fixture();
  raw.battle_config.banned_operators = ['初雪'];
  assert.match(render(live(find, context(raw)), 'chuxue'), /初雪已因禁选离池/);
  const banned = buildDispatch(catalog, { ...manualScenario(), bans: ['炎', '维多利亚'] }, rules, false);
  assert.match(render(banned, '烛煌'), /烛煌已因禁选离池/);
  assert.match(render(manual('', 4), '不存在'), /没有匹配的干员/);
});

test('姓名、ID、本席禁用位和多核心禁选共同约束使用者及结果', () => {
  for (const kind of ['name', 'id', 'slot']) {
    const raw = fixture();
    if (kind === 'name') raw.battle_config.banned_operators = ['初雪'];
    if (kind === 'id') raw.battle_config.banned_char_ids = [op('初雪').charId];
    if (kind === 'slot') raw.lineups[1].squad.push({ ...piece('初雪', 2), is_banned: true });
    const model = live({ pick: '初雪' }, context(raw));
    assert.equal(model.pick, '', kind);
    assert.equal(model.route?.op.name, '镜匠');
    assert.deepEqual(names(model.route!.choices), ['镜匠', '夜莺']);
    assert.deepEqual(model.carriers.map(r => r.op.name), ['镜匠', '流明']);
  }
  assert.equal(blockedByBonds(op('烛煌'), ['炎', '迅捷'], catalog), false);
  assert.equal(blockedByBonds(op('烛煌'), ['炎', '维多利亚'], catalog), true);
  assert.equal(blockedByBonds(op('夜莺'), ['聚合'], catalog), false);
  assert.equal(blockedByBonds(op('夜莺'), ['聚合', '协防干员'], catalog), true);
});

test('最少禁选保留目标和载体，排除不可禁盟约，图鉴原序与核心优先有别', () => {
  assert.deepEqual(minimumBans(manual('夜莺', 4)).map(p => p.extra), [[]]);
  const plans = minimumBans(manual('空弦', 3));
  assert.deepEqual(plans.map(p => p.extra[0]).sort(), ['卡西米尔', '维多利亚'].sort());
  assert.ok(plans.every(p => p.extra.length === 1 && p.choices.includes(op('空弦')) && p.choices.length <= 3));
  const blaze = minimumBans(manual('烛煌', 6));
  assert.deepEqual(blaze.map(p => [p.source.name, ...p.extra]), [['哈洛德', '维多利亚']]);
  assert.equal(manual('老鲤', 5, { forward: true }).route?.key, '投资人');
  assert.equal(manual('老鲤', 5, { forward: true, coreFirst: true }).route?.key, '炎');
});

test('信标只看同阶，拒绝自编、外援和铁皮；每页五人，反查自动定位最后一页', () => {
  const raw = fixture();
  raw.lineups[1].shop_level = 1;
  raw.lineups[1].bench = [piece('流明', 3, 'chess_char_5_diy1_a'), piece('赤刃明霄陈', 4), piece('“暴躁铁皮”', 5)];
  const model = live({ item: 'beacon', pick: '镜匠' }, context(raw));
  assert.deepEqual(model.carriers.map(r => r.op.name), ['镜匠', '初雪']);
  assert.ok(model.targets.includes(op('烛煌')));
  const choices = model.route!.choices;
  assert.ok(choices.length >= 20 && choices.every(o => o.tier === 1));
  const seen = new Set<string>();
  for (let i = 0; i < choices.length; i += 5) {
    const page = live({ item: 'beacon', forward: false, pick: choices[i].name, source: '镜匠' }, context(raw));
    const html = renderToStaticMarkup(createElement(Results, { model: page, update() {}, compact: true }));
    const labels = [...html.matchAll(/aria-label="反查([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(labels, names(choices.slice(i, i + 5)));
    labels.forEach(n => seen.add(n));
    assert.match(html, /同阶二选一[\s\S]*原干员会被销毁/);
  }
  assert.equal(seen.size, choices.length);
});

test('电话普通/精锐与全阶，森蚺特殊对象仅电话可用；人事部记录为优先刷新', () => {
  const raw = fixture();
  raw.lineups[1].shop_level = 2;
  raw.lineups[1].deployed = [piece('“暴躁铁皮”', 11)];
  raw.lineups[1].bench = [];
  const ctx = context(raw);
  const phone = live({ item: 'phone', special: true }, ctx);
  assert.equal(phone.route?.op.charId, PHONE_BOT);
  assert.deepEqual(names(phone.route!.choices), ['镜匠']);
  assert.match(describeRoute(phone.route!, phone.rules, 2).title, /随机获得 1 名/);
  const elite = live({ item: 'phone', elite: true, allTiers: true }, ctx);
  assert.equal(elite.route?.choices.length, 8);
  assert.match(describeRoute(elite.route!, elite.rules, 2).title, /随机获得 2 名/);
  for (const item of ['pager', 'record', 'beacon'] as const) assert.equal(live({ item }, ctx).carriers.length, 0);
  const record = live({ item: 'record', ...find });
  const text = describeRoute(record.route!, record.rules, 4);
  assert.match(text.title, /优先刷新 1 次/);
  assert.match(text.note, /不保证/);
  assert.doesNotMatch(text.note, /必得|%/);
});

test('未确认、阵容为空、断档、旧回合和无本人等级均不借其他席位', () => {
  const raw = fixture();
  raw.battle_config.bans_confirmed = false;
  assert.equal(live(find, context(raw)).error, '等待确认本局禁选');
  raw.battle_config.bans_confirmed = true;
  const ctx = context(raw);
  const report = ctx.report!;
  const invalidFrames: Partial<BattleReport>[] = [{ current: null }, { current: 9 }, { self: null }, { lineups: {} },
    { lineups: { 1: { ...report.lineups[1], shopLevel: null } }, shopLevels: { 2: 6 } }];
  for (const invalid of invalidFrames) {
    const model = live(find, { ...ctx, report: { ...report, ...invalid } });
    assert.match(model.error, /未同步/);
    assert.equal(model.route, undefined);
  }
  assert.equal(live(find, ctx).route?.op.name, '镜匠');
  raw.lineups[1].deployed = raw.lineups[1].bench = [];
  assert.equal(live(find, context(raw)).routes.length, 0);
});

test('R4 棋子表不随 R5 位置帧续期，实收新表才恢复；旧壳区分缺表和卖空', () => {
  const raw = fixture();
  const seat = raw.lineups[1];
  seat.bench = [];
  raw.capture.round = seat.round = seat.pieces_round = 4;
  assert.deepEqual(live(find, context(raw)).carriers.map(r => r.op.name), ['镜匠', '初雪']);
  raw.capture.round = seat.round = 5;
  assert.equal(context(raw).report!.lineups[1].piecesRound, 4);
  assert.match(live(find, context(raw)).error, /未同步/);
  seat.pieces_round = 0;
  assert.equal(context(raw).report!.lineups[1].piecesRound, 0);
  assert.match(live(find, context(raw)).error, /未同步/);
  delete seat.pieces_round;
  seat.piecesRound = 5;
  seat.deployed = [piece('镜匠', 1)];
  assert.deepEqual(live(find, context(raw)).carriers.map(r => r.op.name), ['镜匠']);
  delete seat.piecesRound;
  assert.equal(context(raw).report!.lineups[1].piecesRound, undefined);
  assert.equal(live(find, context(raw)).error, '');
  seat.deployed = [];
  assert.match(live(find, context(raw)).error, /未同步/);
  seat.deployed_count = 0;
  assert.equal(live(find, context(raw)).error, '');
});

test('双窗换窗撤销不再透传旧报告，老壳缺少 overlaySession 仍可跟随', () => {
  const ctx = context();
  for (const overlaySession of ['overlay-1', '', undefined]) {
    const feed = dispatchFeed({ overlaySession, report: ctx.raw }, ctx.report);
    const current = { ...ctx, ...feed };
    assert.equal(feed.raw, overlaySession === '' ? null : ctx.raw);
    for (const html of [renderToStaticMarkup(createElement(Main, { context: current })),
      renderToStaticMarkup(createElement(HudPanel, { context: current }))]) {
      if (overlaySession === '') assert.doesNotMatch(html, /持有 3|给镜匠用|跟随本局/);
      else assert.match(html, /持有 3|给镜匠用/);
    }
  }
});

test('React 连续换局：同号不同 continuity、换窗和 1→2→1 均不重放 HUD 跳转', () => {
  const ctx = context();
  const report = { ...ctx.report!, match: 1 };
  const request = { ...INITIAL_SELECTION, ...find, matchId: 1 };
  const a = { ...report, continuity: 'a'.repeat(32) };
  const b = { ...report, continuity: 'b'.repeat(32) };
  const frames = [
    [{ ...ctx, report }, { ...ctx, report: null }, { ...ctx, report }, { ...ctx, report: { ...report, match: 2 } }, { ...ctx, report }],
    [{ ...ctx, report: a }, { ...ctx, report: null }, { ...ctx, report: a }, { ...ctx, report: b }, { ...ctx, report: a }],
    ['overlay-1', 'overlay-1', 'overlay-1', '', 'overlay-2'].map(overlaySession =>
      ({ ...ctx, ...dispatchFeed({ overlaySession, report: ctx.raw }, report) })),
  ];
  function Probe({ sequence }: { sequence: DispatchContext[] }) {
    const [index, advance] = useState(0);
    const entry = useDispatchMatch(sequence[index], request);
    const [initial] = useState(entry.key);
    assert.equal(entry.request, index < 3 ? request : undefined);
    if (index < 3) assert.equal(entry.key, initial);
    if (index === 3) assert.notEqual(entry.key, initial);
    if (index + 1 < sequence.length) advance(index + 1);
    return null;
  }
  for (const sequence of frames) renderToStaticMarkup(createElement(Probe, { sequence }));
});

test('局外完整推演进入手动模式，保留道具、方向和超阶目标', () => {
  const request = { ...INITIAL_SELECTION, item: 'record' as const, forward: false, pick: '烛煌' };
  const html = renderToStaticMarkup(createElement(Main, { context: { ...context(), report: null }, request }));
  assert.match(html, /手动推演/);
  assert.match(html, /aria-label="人事部记录" aria-pressed="true"/);
  assert.match(html, /目标 · 烛煌/);
  assert.doesNotMatch(html, /跟随本局|本人本回合阵容未同步/);
});

test('真实 Hook 连续换帧：目标与载体失效后不复活，断档保留意图但不输出候选', () => {
  const ctx = context();
  const raw = fixture();
  raw.battle_config.banned_char_ids = [op('初雪').charId];
  const banned = context(raw);
  const frames = [ctx, { ...ctx, report: null }, ctx, banned, ctx];
  function Probe({ forward }: { forward: boolean }) {
    const [index, advance] = useState(0);
    const { model } = useDispatch({ context: frames[index], request: {
      ...INITIAL_SELECTION, forward, pick: '初雪', source: forward ? '' : '镜匠',
    } }, true);
    if (index === 1) assert.equal(model.route, undefined);
    if (index === 2) assert.equal(model.rules.pick, '初雪');
    if (index === 4) {
      assert.equal(model.rules.pick, '');
      assert.equal(model.rules.source, '');
      assert.equal(model.route?.op.name, forward ? '镜匠' : undefined);
    } else advance(index + 1);
    return null;
  }
  for (const forward of [false, true]) renderToStaticMarkup(createElement(Probe, { forward }));
});

test('活跃目录新增、退役、非法补丁拒收，旧序列与单个道具机制变动分别门控', t => {
  let changes = 0;
  const off = subscribeSeasonCatalog(() => changes++);
  t.after(() => { off(); applyRuntimeSeasonPatch(null); });
  const patch = (seasonPatch: object) => applyRuntimeSeasonPatch({ seasonPatch });
  const ctx = context();
  const next = patch({ operators: { 新成员: { charId: 'char_test', tier: 2, covenants: ['协防干员'], searchKeys: 'member' } },
    retiredOperators: ['初雪'] });
  const nextModel = live(find, { ...ctx, catalog: next });
  assert.deepEqual(names(nextModel.route!.choices), ['镜匠', '夜莺', '新成员']);
  assert.match(next.operatorByName.get('新成员')!.searchKeys, /member/);
  assert.equal(patch({ operators: { 初雪: { tier: 0 } } }), next);
  assert.equal(changes, 1);
  const bad = buildSeasonCatalog({ operators: { 初雪: { tier: 0 } } });
  assert.match(live(find, { ...ctx, catalog: bad }).error, /暂停/);
  assert.match(live(find, { ...ctx, catalog: patch({ seasonId: 'act3autochess-v3_1' }) }).error, /序列/);
  for (const field of ['name', 'normalDesc', 'eliteDesc']) {
    const changed = patch({ equips: [{ ...dispatchEquipment(catalog, 'phone'), [field]: '变更' }] });
    assert.match(live({ item: 'phone' }, { ...ctx, catalog: changed }).error, /简易通讯机.*暂停/);
    assert.equal(live(find, { ...ctx, catalog: changed }).route?.op.name, '镜匠');
  }
});

test('HUD 动作白名单净化、旧端哨兵往返与畸形载荷拦截', async () => {
  const sent: HudOverlayAction[] = [];
  const selection = { ...INITIAL_SELECTION, ...find, item: 'phone' as const, elite: true, allTiers: true, source: '镜匠', matchId: 3 };
  assert.ok(await openHudDispatch({ dispatchAction: async action => {
    sent.push(action);
    return { ok: action.type === 'select-comp' };
  } }, selection));
  assert.equal(sent.length, 2);
  assert.deepEqual(parseHudDispatch(sent[0]), selection);
  assert.deepEqual(parseHudDispatch(sent[1]), selection);
  assert.ok(sent[1].compId!.length <= 120);
  const legacy = { dispatchAction: async (action: HudOverlayAction) => {
    sent.push(action);
    return { ok: action.type === 'select-comp' };
  } };
  const withColon = { ...selection, pick: '夜:莺', source: '镜:%匠' };
  assert.equal(await openHudDispatch(legacy, withColon), true);
  assert.deepEqual(parseHudDispatch(sent.at(-1)!), withColon);
  assert.equal(await openHudDispatch(legacy, { ...selection, pick: '镜'.repeat(32) }), false);
  assert.equal(sent.at(-1)!.type, 'open-dispatch');
  assert.equal(parseHudDispatch({ type: 'select-comp', compId: HUD_DISPATCH_PREFIX + 'pager:1000:1:%E5:' }), null);
  assert.equal(parseHudDispatch({ type: 'select-comp', compId: HUD_DISPATCH_PREFIX + 'pager:1000:1:' + 'x'.repeat(120) + ':' }), null);
  assert.equal(parseHudDispatch({ type: 'select-comp', compId: HUD_DISPATCH_PREFIX + 'bad' }), null);
  assert.equal(parseHudDispatch({ type: 'open-dispatch' }), null);
  const bad = { type: 'open-dispatch', item: 'record', forward: 1, pick: 123, source: 'x'.repeat(100), special: true };
  assert.deepEqual(parseHudDispatch(bad as unknown as HudOverlayAction),
    { ...INITIAL_SELECTION, item: 'record', forward: false, source: 'x'.repeat(32) });
});

test('原生 HUD 白名单只转发净化字段，Lite 和范围外道具均拒绝', t => {
  const { installHudOverlay } = createRequire(import.meta.url)('../../electron/hud-overlay.cjs');
  const sent: HudOverlayAction[] = [];
  const create = (mode: string) => {
    const hud = installHudOverlay({ product: { mode }, ipcMain: { handle() {}, removeHandler() {} },
      onAction: (action: HudOverlayAction) => sent.push(action) });
    t.after(() => hud.dispose());
    return hud;
  };
  const full = create('full');
  const raw = { type: 'open-dispatch', item: 'phone', forward: 1, pick: ' 夜莺 ', source: '镜匠', allTiers: true, extra: true };
  assert.equal(create('telemetry').dispatchAction(raw).ok, false);
  assert.equal(full.dispatchAction({ ...raw, item: 'ticket' }).ok, false);
  assert.equal(full.dispatchAction(raw).ok, true);
  assert.deepEqual(sent, [{ ...INITIAL_SELECTION, type: 'open-dispatch', item: 'phone', forward: false,
    pick: '夜莺', source: '镜匠', allTiers: true }]);
});

test('主窗与 HUD 真实渲染同池；新局不重放旧选择，局外不伪造持有', () => {
  const ctx = context();
  const request = { ...INITIAL_SELECTION, pick: '镜匠', matchId: ctx.report!.match! };
  for (const html of [renderToStaticMarkup(createElement(Main, { context: ctx, request })),
    renderToStaticMarkup(createElement(HudPanel, { context: ctx }))]) {
    assert.match(html, /给镜匠用[\s\S]*3 → 5/);
    assert.deepEqual([...html.matchAll(/aria-label="反查([^"]+)"/g)].map(m => m[1]), ['镜匠', '初雪', '夜莺']);
    assert.doesNotMatch(html, /src="https?:/);
  }
  const next = { ...ctx, report: { ...ctx.report!, match: 4 } };
  assert.doesNotMatch(renderToStaticMarkup(createElement(Main, { context: next, request })), /aria-label="反查/);
  assert.match(renderToStaticMarkup(createElement(Main, { context: { ...ctx, report: null } })), /手动推演/);
});

test('图鉴不含调度；完整版 HUD 可不锁阵直接打开调度，Lite 拒绝恢复调度页', () => {
  const props = { activeTab: 'weapons' as const, bannedCovenants: [], selectedMapId: 'bf-01', stageMode: '道中' as const,
    selectedPlacement: null, onChangeTab() {}, onSelectMapId() {}, onChangeStageMode() {}, onSelectCompId() {},
    onSelectPlacement() {}, onOpenImage() {} };
  assert.doesNotMatch(renderToStaticMarkup(createElement(PactEncyclopediaHub, props)), /调度推演/);
  assert.deepEqual(HUD_V2_TABS_FULL.map(([, label]) => label),
    ['本回合跟打', '全局跟打', '出装', '调度', '出怪预告', '漏兜·DPS', '回合明细', '描框预选']);
  assert.equal(resolveHudV2EffectiveTab('dispatch', false), 'dispatch');
  assert.equal(resolveHudV2EffectiveTab('dispatch', true), 'intel');
  const previewState = buildHudDemoPreview('leak_r8')!.previewState;
  previewState.guide = { round: 8, compTitle: '', paceTip: '' };
  const render = (initialRibbonTab: 'equip' | 'dispatch') => renderToStaticMarkup(createElement(HudStrip, {
    previewState, ribbonV2: true, initialExpanded: true, initialRibbonTab,
  }));
  const equip = render('equip'), dispatch = render('dispatch');
  assert.match(equip, /请先在主窗口锁定阵容/);
  assert.doesNotMatch(equip, /调度道具|d-hud-equip-modes/);
  assert.match(dispatch, /aria-selected="true"[^>]*>调度<\/button>/);
  assert.doesNotMatch(dispatch, /请先在主窗口锁定阵容|is-guide-locked/);
  const previous = PRODUCT_BRAND.mode;
  try {
    PRODUCT_BRAND.mode = 'telemetry';
    assert.doesNotMatch(render('dispatch'), />调度<\/button>|调度推演/);
  } finally { PRODUCT_BRAND.mode = previous; }
});
