// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { MobileCaptureState } from '../mobile/MobileCapturePanel';
import { PlazaApiError, submitAnonymousAiTraces } from '../shared/plazaApi';
import { readBattleReport, type PrepTraceFrame } from './battleReportData';
import { updateLiveReport, type ReportRecord } from './battleReports';
import { setMetaTelemetryEnabled } from './metaTelemetryReporter';
import { needsDesktopTelemetryDispatch } from './useMetaTelemetryReporter';
import { validateTraceRecordV1 } from '../../cloudflare/src/aiTraceRoutes.mjs';
import {
  AI_TRACE_BATCH_MAX_BYTES,
  AI_TRACE_BATCH_MAX_ITEMS,
  AI_TRACE_ENABLED_STORAGE_KEY,
  AI_TRACE_FLUSH_BYTES_THRESHOLD,
  AI_TRACE_MAX_FRAMES,
  AI_TRACE_QUEUE_MAX_BYTES,
  AI_TRACE_QUEUE_MAX_ITEMS,
  buildAiTraceFromDesktopRecord,
  buildAiTraceFromMobileCapture,
  enqueueAiTraceRecord,
  flushAiTraceQueue,
  isAiTraceEnabled,
  parseMobilePrepTraceBridgeJson,
  readAiTraceQueue,
  sanitizePrepTraceForSubmit,
  selectAiTraceBatch,
  setAiTraceEnabled,
  shouldFlushAiTraceQueue,
  shouldSampleAiTrace,
  TELEMETRY_PRIVACY_DESCRIPTION,
  type TraceRecordV1,
  writeAiTraceQueue,
} from './aiTraceReporter';

function makeMemoryLocalStorage(opts?: { quotaBytes?: number }) {
  const store = new Map<string, string>();
  const api = {
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    setItem(key: string, value: string) {
      const str = String(value);
      if (opts?.quotaBytes !== undefined) {
        let total = Buffer.byteLength(str, 'utf8');
        for (const [k, v] of store.entries()) {
          if (k !== key) total += Buffer.byteLength(v, 'utf8');
        }
        if (total > opts.quotaBytes) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
      }
      store.set(key, str);
    },
    removeItem(key: string) { store.delete(key); },
    clear() { store.clear(); },
    key(i: number) { return [...store.keys()][i] ?? null; },
    get length() { return store.size; },
  };
  return api;
}

function makePrepFrames(count: number, startRound = 1): PrepTraceFrame[] {
  const frames: PrepTraceFrame[] = [];
  for (let i = 0; i < count; i++) {
    const r = Math.min(15, startRound + Math.floor(i / 2));
    frames.push({
      s: i + 1,
      r,
      t: i * 1250,
      lv: Math.min(6, Math.max(1, Math.ceil(r / 2))),
      c: 10 + (i % 9),
      fr: i % 2,
      rq: i + 1,
      gt: 0,
      sr: 0,
      sk: [1, 2, 0, 1, 1],
      sh: [[0, 3, 1042, 0], [1, 4, 2011, 1]],
      p: [[101, 2005, 65537, 1, 0, [301]]],
      eq: [[301, 4012], [305, 4019]],
      bd: [[6, 12, 2]],
    });
  }
  return frames;
}

function makeDesktopRecord(overrides?: {
  modeId?: string;
  maxRound?: number;
  prepFrames?: PrepTraceFrame[];
  prepTraceTruncated?: boolean;
  autopilot?: boolean;
  defeatedBossRounds?: number[];
  updated?: number;
  key?: string;
}): ReportRecord {
  const maxRound = overrides?.maxRound ?? 14;
  const rounds: Record<string, unknown> = {};
  for (let r = 1; r <= maxRound; r++) {
    rounds[String(r)] = {
      round: r,
      phase: r === 14 ? 'boss' : 'self',
      leaks: { '1': 0, '2': 1 },
      boss_damage: r >= 14 ? { '1': 245000, '2': 180000 } : {},
      boss_ended: r >= 14,
      rows: [],
    };
  }
  const raw = {
    capture: { match: 77, round: maxRound, phase: 'end', self: 1, self_basis: 'direct', ...(overrides?.autopilot ? { autopilot: true } : {}) },
    battle_config: {
      mode_id: overrides?.modeId ?? 'mode_multi_hard',
      stage_id: 'act3autochess_m04',
      catalog_version: 'seq1',
      boss_id: 'boss_alpha',
      hidden_boss_id: 'boss_hidden',
      banned_bonds: ['bond_sarkaz', 'bond_yan'],
    },
    players: {
      '1': '机密博士昵称_SecretDoc#9527',
      '2': 'TeammateAlpha#1111',
      '3': 'TeammateBeta#2222',
      '4': 'TeammateGamma#3333',
    },
    accounts: { '1': 'uid_88889999' },
    nickname: 'SecretDoc',
    uid: '88889999',
    ip: '192.168.1.99',
    room_id: 'room_secret_abc',
    local_path: 'C:\\Users\\Doctor\\Documents',
    hp: { '1': 24, '2': 18, '3': 0, '4': 12 },
    eliminated: { '3': 11 },
    defeated_boss_rounds: overrides?.defeatedBossRounds ?? [14],
    lineups: {
      '1': { skill_id: 'chess_skill_w', strategist: '维什戴尔', shop_level: 6 },
    },
    rounds,
    prep_trace: overrides?.prepFrames ?? makePrepFrames(6, 1),
    ...(overrides?.prepTraceTruncated ? { prep_trace_truncated: true } : {}),
  };
  const report = readBattleReport(raw);
  return {
    key: overrides?.key ?? 'run1:77',
    label: '测试战报',
    seenAt: overrides?.updated ?? 1765000000000,
    report,
  };
}

function assertZeroPii(record: TraceRecordV1, forbiddenSubstrings: string[]) {
  const allowedTopKeys = new Set([
    'v', 'traceId', 'catalogVersion', 'playType', 'modeId', 'stageId',
    'bossId', 'hiddenBossId', 'bannedBonds', 'selfSeat', 'strategistId',
    'maxRound', 'clearedR14', 'clearedR15', 'prepTraceTruncated', 'prepTrace', 'rounds',
  ]);
  for (const key of Object.keys(record)) {
    assert.ok(allowedTopKeys.has(key), `Unexpected top-level key: ${key}`);
  }

  const forbiddenKeyRe = /^(players|accounts|nickname|playerName|names|uid|ip|email|roomId|room_id|local_path|updatedAt|startedAt|wallTime)$/i;
  const walk = (node: unknown, path: string) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((v, idx) => walk(v, `${path}[${idx}]`));
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      assert.ok(!forbiddenKeyRe.test(k), `Forbidden PII key "${k}" at ${path}.${k}`);
      if (typeof v === 'number') {
        // Must never leak Unix wall-clock timestamps (seconds >= 1e9 or ms >= 1e12)
        assert.ok(v < 1_000_000_000, `Suspicious wall-clock number ${v} at ${path}.${k}`);
      }
      walk(v, `${path}.${k}`);
    }
  };
  walk(record, 'root');

  const serialized = JSON.stringify(record);
  for (const needle of forbiddenSubstrings) {
    assert.ok(!serialized.includes(needle), `PII substring "${needle}" leaked into TraceRecordV1`);
  }
}

test('buildAiTraceFromDesktopRecord produces strict zero-PII TraceRecordV1 and strips all player/account/wall-clock fields', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const entry = makeDesktopRecord();
    const record = await buildAiTraceFromDesktopRecord(entry);
    assert.ok(record, 'expected high-value hard match to produce TraceRecordV1');
    assert.equal(record.v, 1);
    assert.match(record.traceId, /^[0-9a-f]{32}$/);
    assert.equal(record.catalogVersion, 'seq1');
    assert.equal(record.playType, 'ally');
    assert.equal(record.modeId, 'mode_multi_hard');
    assert.equal(record.stageId, 'act3autochess_m04');
    assert.equal(record.bossId, 'boss_alpha');
    assert.equal(record.hiddenBossId, 'boss_hidden');
    assert.deepEqual(record.bannedBonds, ['bond_sarkaz', 'bond_yan']);
    assert.equal(record.selfSeat, 1);
    assert.equal(record.strategistId, 'chess_skill_w');
    assert.equal(record.maxRound, 14);
    assert.equal(record.clearedR14, true);
    assert.equal(record.clearedR15, false);
    assert.equal(record.prepTrace.length, 6);
    assertZeroPii(record, [
      'SecretDoc', '9527', 'TeammateAlpha', 'TeammateBeta', 'TeammateGamma',
      'uid_88889999', '192.168.1.99', 'room_secret_abc', 'C:\\Users', '1765000000000',
    ]);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});

test('eligibility filters enforce master switch, autopilot, excluded modes, min round 6, min 3 frames, and 800-frame cap', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    // Master switch off disables AI trace even when sub-switch is on
    setAiTraceEnabled(true);
    setMetaTelemetryEnabled(false);
    assert.equal(isAiTraceEnabled(), false);
    assert.equal(await buildAiTraceFromDesktopRecord(makeDesktopRecord()), null);

    setMetaTelemetryEnabled(true);
    assert.equal(isAiTraceEnabled(), true);

    // Autopilot match rejected
    assert.equal(await buildAiTraceFromDesktopRecord(makeDesktopRecord({ autopilot: true })), null);
    // Excluded modes rejected
    assert.equal(await buildAiTraceFromDesktopRecord(makeDesktopRecord({ modeId: 'mode_training_2' })), null);
    assert.equal(await buildAiTraceFromDesktopRecord(makeDesktopRecord({ modeId: 'mode_solo_stage' })), null);
    // maxRound < 6 rejected
    assert.equal(await buildAiTraceFromDesktopRecord(makeDesktopRecord({ maxRound: 5 })), null);
    // prepTrace.length < 3 rejected
    assert.equal(await buildAiTraceFromDesktopRecord(makeDesktopRecord({ prepFrames: makePrepFrames(2) })), null);

    // > 800 frames capped to 800 and marked prepTraceTruncated = true
    const overFrames = makePrepFrames(820);
    const overRecord = makeDesktopRecord({ prepFrames: overFrames, key: 'run1:over' });
    // readBattleReport already caps at 800; also test direct oversized array on BattleReport
    overRecord.report.prepTrace = overFrames;
    const built = await buildAiTraceFromDesktopRecord(overRecord, { ignoreDedupe: true });
    assert.ok(built);
    assert.equal(built.prepTrace.length, AI_TRACE_MAX_FRAMES);
    assert.equal(built.prepTraceTruncated, true);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});

test('trace privacy gates fail closed and a failed master opt-out stops the next offline batch', async () => {
  const orig = globalThis.localStorage;
  const storage = makeMemoryLocalStorage();
  const { getItem, setItem } = storage;
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  try {
    storage.getItem = key => {
      if (key === AI_TRACE_ENABLED_STORAGE_KEY) throw new Error('SecurityError');
      return getItem(key);
    };
    assert.equal(isAiTraceEnabled(), false);
    storage.getItem = getItem;
    storage.setItem = () => { throw new Error('QuotaExceededError'); };
    setAiTraceEnabled(false);
    assert.equal(isAiTraceEnabled(), false);
    storage.setItem = setItem;
    setAiTraceEnabled(true);
    assert.equal(isAiTraceEnabled(), true);

    // 两个序列分批发送，第一批请求期间关掉总开关，第二批必须留在本机。
    const record = await buildAiTraceFromDesktopRecord(makeDesktopRecord());
    assert.ok(record);
    enqueueAiTraceRecord(record);
    for (let i = 0; i < AI_TRACE_BATCH_MAX_ITEMS; i++) {
      enqueueAiTraceRecord({ ...record, catalogVersion: 'seq0', traceId: i.toString(16).padStart(32, '0') });
    }
    const result = await flushAiTraceQueue({
      reason: 'manual',
      submitFn: async ({ count }) => {
        storage.setItem = () => { throw new Error('QuotaExceededError'); };
        setMetaTelemetryEnabled(false);
        storage.setItem = setItem;
        return { ok: true, accepted: count };
      },
    });
    assert.equal(isAiTraceEnabled(), false);
    assert.equal(result.sentBatches, 1);
    assert.equal(result.remainingQueue, AI_TRACE_BATCH_MAX_ITEMS);
    assert.equal((await flushAiTraceQueue({ reason: 'startup' })).skippedReason, 'disabled');
  } finally {
    storage.setItem = setItem;
    setMetaTelemetryEnabled(true);
    setAiTraceEnabled(true);
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true });
  }
});

test('deterministic stratified sampling collects 100% high-value/cleared and 25% of other valid matches', () => {
  for (const prefix of ['0000', '0018', '0019', '0063', 'ffff']) {
    const id = `${prefix}${'a'.repeat(28)}`;
    assert.equal(shouldSampleAiTrace(id, 'mode_multi_abyss', false, false), true);
    assert.equal(shouldSampleAiTrace(id, 'mode_multi_hard', false, false), true);
    assert.equal(shouldSampleAiTrace(id, 'mode_single_15', false, false), true);
    assert.equal(shouldSampleAiTrace(id, 'mode_single_20', false, false), true);
    assert.equal(shouldSampleAiTrace(id, 'mode_multi_normal', true, false), true);
    assert.equal(shouldSampleAiTrace(id, 'mode_single_8', false, true), true);
  }
  let sampled = 0;
  for (let i = 0; i < 100; i++) {
    const hex4 = i.toString(16).padStart(4, '0');
    const id = `${hex4}${'b'.repeat(28)}`;
    if (shouldSampleAiTrace(id, 'mode_multi_normal', false, false)) sampled += 1;
  }
  assert.equal(sampled, 25);
});

test('updateLiveReport preserves longer prepTrace, prepTraceTruncated, bannedBonds, and autopilot across live snapshots', () => {
  const prev = makeDesktopRecord({ prepFrames: makePrepFrames(12), prepTraceTruncated: true, autopilot: true }).report;
  const incoming = makeDesktopRecord({ prepFrames: [], prepTraceTruncated: false, autopilot: false }).report;
  incoming.prepTrace = undefined;
  incoming.bannedBonds = undefined;
  const step1 = updateLiveReport({ history: [] }, prev, 1, 1000);
  const step2 = updateLiveReport(step1, incoming, 1, 2000);
  const merged = step2.live?.report;
  assert.ok(merged);
  assert.equal(merged.prepTrace?.length, 12);
  assert.equal(merged.prepTraceTruncated, true);
  assert.equal(merged.autopilot, true);
  assert.deepEqual(merged.bannedBonds, ['bond_sarkaz', 'bond_yan']);
});

test('buildAiTraceFromMobileCapture merges bridge prep_trace with zero PII', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const cap: MobileCaptureState = {
      running: true,
      status: 'running',
      message: 'ok',
      packets: 100,
      messages: 50,
      matchSerial: 9,
      round: 14,
      phase: 'end',
      selfSeat: 2,
      selfHp: 19,
      bossHp: 0,
      bossTotalDamage: 300000,
      bansConfirmed: true,
      banned_bonds: ['bond_laterano'],
      bannedCovenants: ['拉特兰'],
      mode_id: 'mode_multi_abyss',
      stage_id: 'act3autochess_m07',
      boss_id: 'boss_beta',
      hidden_boss_id: 'boss_h2',
      defeatedBossRounds: [14],
      lineups: { '2': { skill_id: 'chess_skill_kal' } },
      seats: [{ seat: 2, name: '手机玩家机密昵称', hp: 19, isSelf: true, leaked: 0, assisted: 2, covered: 0, escaped: 0, shopLevel: 6 }],
      rounds: [{ round: 14, totalLeaks: 0, totalAssisted: 2, totalEscaped: 0, seats: [{ seat: 2, leaked: 0, assisted: 2, covered: 0, escaped: 0 }], enemies: [] }],
      boss: {
        enemyId: 'boss_beta',
        name: '测试首领',
        hp: 0,
        maxHp: 300000,
        hpPct: 0,
        teamDamage: 300000,
        teamDps: 5000,
        elapsedSec: 60,
        players: [{ rank: 1, seat: 2, name: '手机玩家机密昵称', isSelf: true, damage: 120000, dps: 2000, sharePct: 40 }],
      },
      forecastRound: 14,
      forecastEnemies: [],
      forecastText: '',
      leak: { round: 14, totalLeaks: 0, assistKills: 2, uncoveredLeaks: 0, summary: '', enemies: [] },
      updatedAt: 1765001234567,
    };
    const bridge = parseMobilePrepTraceBridgeJson(JSON.stringify({
      matchSerial: 9,
      prep_trace: makePrepFrames(5, 1),
      prep_trace_truncated: false,
    }));
    const rec = await buildAiTraceFromMobileCapture(cap, 1765001200000, bridge);
    assert.ok(rec);
    assert.equal(rec.selfSeat, 2);
    assert.equal(rec.strategistId, 'chess_skill_kal');
    assert.equal(rec.bossId, 'boss_beta');
    assert.equal(rec.hiddenBossId, 'boss_h2');
    assert.equal(rec.prepTrace.length, 5);
    assertZeroPii(rec, ['手机玩家机密昵称', '1765001234567', '1765001200000']);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});

test('localStorage queue enforces <= 8 items, <= 1.8 MiB budget, and survives QuotaExceededError via FIFO eviction', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    for (let i = 0; i < 11; i++) {
      const entry = makeDesktopRecord({ key: `run1:${i}`, updated: 1765000000000 + i * 3_600_000 });
      const rec = await buildAiTraceFromDesktopRecord(entry, { ignoreDedupe: true });
      assert.ok(rec);
      enqueueAiTraceRecord(rec, 1000 + i * 100);
    }
    const q = readAiTraceQueue();
    assert.equal(q.length, AI_TRACE_QUEUE_MAX_ITEMS);
    // Oldest 3 (0,1,2) evicted, newest 8 (3..10) retained
    assert.equal(q[0].addedAt, 1000 + 3 * 100);
    assert.equal(q[7].addedAt, 1000 + 10 * 100);

    // Byte budget <= 1.8 MiB enforcement: 8 records x ~280 KiB = ~2.2 MiB > 1.8 MiB triggers FIFO eviction
    const denseFrames: PrepTraceFrame[] = makePrepFrames(800).map((f) => ({
      ...f,
      p: [
        [101, 2005, 65537, 1, 0, [301, 302]],
        [102, 2006, 65538, 1, 0, [303, 304]],
        [103, 2007, 65539, 1, 0, [305]],
        [104, 2008, 65540, 1, 0, [306]],
        [105, 2009, 65541, 1, 0, [307]],
      ],
    }));
    const bigItems = [];
    for (let i = 0; i < 8; i++) {
      const rec = await buildAiTraceFromDesktopRecord(
        makeDesktopRecord({ key: `big:${i}`, prepFrames: denseFrames, updated: 1765100000000 + i * 3_600_000 }),
        { ignoreDedupe: true },
      );
      assert.ok(rec);
      bigItems.push({ id: rec.traceId, addedAt: i + 1, attempts: 0, bytes: Buffer.byteLength(JSON.stringify(rec), 'utf8'), record: rec });
    }
    const rawBigBytes = Buffer.byteLength(JSON.stringify(bigItems), 'utf8');
    assert.ok(rawBigBytes > AI_TRACE_QUEUE_MAX_BYTES, `expected fixture > 1.8 MiB, got ${rawBigBytes}`);
    const persisted = writeAiTraceQueue(bigItems);
    assert.ok(persisted.length < 8 && persisted.length >= 1);
    assert.ok(Buffer.byteLength(JSON.stringify(persisted), 'utf8') <= AI_TRACE_QUEUE_MAX_BYTES);

    // QuotaExceededError resilience: tight 6 KiB quota (q is ~16 KiB) evicts oldest silently without throwing
    Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage({ quotaBytes: 6_000 }), configurable: true });
    const tinyRetained = writeAiTraceQueue(q);
    assert.ok(tinyRetained.length < q.length);
    assert.ok(tinyRetained.length >= 1);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});

test('batch selection caps <= 5 items & <= 1.5 MiB and flush honors count/bytes/age/retry-2-drop rules', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const baseNow = 1_765_500_000_000;
    const rec1 = await buildAiTraceFromDesktopRecord(makeDesktopRecord({ key: 'f:1', updated: baseNow }), { ignoreDedupe: true });
    const rec2 = await buildAiTraceFromDesktopRecord(makeDesktopRecord({ key: 'f:2', updated: baseNow + 3_600_000 }), { ignoreDedupe: true });
    assert.ok(rec1 && rec2);

    enqueueAiTraceRecord(rec1, baseNow);
    enqueueAiTraceRecord(rec2, baseNow + 1000);
    const q = readAiTraceQueue();

    // Below 5 items & below 900 KiB & < 6h -> startup does not flush
    assert.equal(shouldFlushAiTraceQueue(q, { reason: 'startup', now: baseNow + 60_000, lastFlushAt: baseNow }), false);
    // >= 6h oldest triggers flush
    assert.equal(shouldFlushAiTraceQueue(q, { reason: 'startup', now: baseNow + 6 * 3_600_000, lastFlushAt: baseNow }), true);
    // >= 900 KiB triggers flush even with 2 items
    assert.equal(shouldFlushAiTraceQueue([
      { ...q[0], bytes: 500 * 1024 },
      { ...q[1], bytes: 500 * 1024 },
    ], { reason: 'startup', now: baseNow + 1000, lastFlushAt: baseNow }), true);
    assert.ok(AI_TRACE_FLUSH_BYTES_THRESHOLD === 900 * 1024);

    // Batch cap <= 5 & <= 1.5 MiB
    const batch = selectAiTraceBatch(q);
    assert.ok(batch);
    assert.ok(batch.batch.length <= AI_TRACE_BATCH_MAX_ITEMS);
    assert.ok(Buffer.byteLength(batch.ndjson, 'utf8') <= AI_TRACE_BATCH_MAX_BYTES);

    // 5xx retry once, drop on 2nd failure (zero retry storm)
    let calls = 0;
    const failingSubmit = async () => {
      calls += 1;
      throw new PlazaApiError('server_error', 503, 'service_unavailable');
    };
    const r1 = await flushAiTraceQueue({ reason: 'manual', now: baseNow + 2000, submitFn: failingSubmit });
    assert.equal(calls, 1);
    assert.equal(r1.droppedRecords, 0);
    assert.equal(r1.remainingQueue, 2);
    assert.equal(readAiTraceQueue()[0].attempts, 1);

    const r2 = await flushAiTraceQueue({ reason: 'manual', now: baseNow + 3000, submitFn: failingSubmit });
    assert.equal(calls, 2);
    assert.equal(r2.droppedRecords, 2);
    assert.equal(r2.remainingQueue, 0);

    // 202 throttled / disabled settles and clears batch immediately
    enqueueAiTraceRecord(rec1, baseNow + 4000);
    const r3 = await flushAiTraceQueue({
      reason: 'manual',
      now: baseNow + 5000,
      submitFn: async () => ({ ok: true, accepted: 0, throttled: true }),
    });
    assert.equal(r3.sentBatches, 1);
    assert.equal(r3.remainingQueue, 0);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});

test('submitAnonymousAiTraces sends gzip NDJSON with required headers and falls back to plaintext when CompressionStream absent', async () => {
  const origFetch = globalThis.fetch;
  const origCS = globalThis.CompressionStream;
  const captured: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({
      url: String(input),
      headers: (init?.headers || {}) as Record<string, string>,
      body: init?.body,
    });
    return new Response(JSON.stringify({ ok: true, accepted: 2, batchKey: 'v1/seq1/2026-12-11/07-abc.ndjson.gz' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const sampleNdjson = '{"v":1,"a":1}\n{"v":1,"a":2}';
    const res1 = await submitAnonymousAiTraces({
      ndjson: sampleNdjson,
      count: 2,
      catalogVersion: 'seq1',
      baseUrl: 'https://api.prts325.top',
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.accepted, 2);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, 'https://api.prts325.top/api/v1/ai-traces/submit');
    assert.equal(captured[0].headers['Content-Type'], 'application/x-ndjson');
    assert.equal(captured[0].headers['X-PRTS-Trace-Schema'], '1');
    assert.equal(captured[0].headers['X-PRTS-Trace-Count'], '2');
    assert.equal(captured[0].headers['X-PRTS-Catalog'], 'seq1');
    if (typeof origCS === 'function') {
      assert.equal(captured[0].headers['Content-Encoding'], 'gzip');
      assert.ok(captured[0].body instanceof Uint8Array);
      assert.equal(gunzipSync(captured[0].body as Uint8Array).toString('utf8'), sampleNdjson);
    }

    // Plaintext fallback when CompressionStream is unavailable
    Object.defineProperty(globalThis, 'CompressionStream', { value: undefined, configurable: true });
    const res2 = await submitAnonymousAiTraces({
      ndjson: sampleNdjson,
      count: 2,
      catalogVersion: 'seq1',
      baseUrl: 'https://api.prts325.top',
    });
    assert.equal(res2.ok, true);
    assert.equal(captured[1].headers['Content-Encoding'], undefined);
    assert.equal(captured[1].body, sampleNdjson);
  } finally {
    globalThis.fetch = origFetch;
    Object.defineProperty(globalThis, 'CompressionStream', { value: origCS, configurable: true });
  }
});

test('privacy description copy stays player-friendly with zero internal jargon or unreleased version leaks', () => {
  assert.match(TELEMETRY_PRIVACY_DESCRIPTION, /脱敏/);
  assert.match(TELEMETRY_PRIVACY_DESCRIPTION, /绝不含玩家昵称/);
  assert.match(TELEMETRY_PRIVACY_DESCRIPTION, /随时可一键关闭/);
  assert.doesNotMatch(TELEMETRY_PRIVACY_DESCRIPTION, /R2|D1|KV|NDJSON|gzip|Worker|3\.1\.2|3\.2\.5/i);
});

test('buildDesktopRounds exports rounds[r].boards (<=64/seat, <=24 equips, <=48 chars) and clamps bonds stacks/count to [0, 65535]', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const entry = makeDesktopRecord({ key: 'run1:boards-bonds' });
    const longCharId = `char_${'x'.repeat(60)}`;
    const longBondId = `bond_${'b'.repeat(60)}`;
    const manyUnits = Array.from({ length: 70 }, (_, idx) => ({
      name: `干员${idx}`,
      charId: idx === 0 ? longCharId : `char_unit_${idx}`,
      tier: 6,
      isGolden: idx % 2 === 0,
      position: idx === 1 ? undefined : 65536 + idx,
      posMeta: idx === 1 ? undefined : ([idx % 4, 1] as [number, number]),
      equipNames: idx === 0
        ? Array.from({ length: 28 }, (_, e) => `  装备_${e}_${'z'.repeat(55)}  `)
        : ['精锐徽章', ''],
    }));
    entry.report.roundLineups = {
      14: {
        1: {
          shopLevel: 6,
          deployed: manyUnits,
          bench: ['后备干员'],
          activeBonds: [
            { bondId: longBondId, name: '高叠层盟约', count: 70000, stacks: 1500, active: true },
            { bondId: 'bond_overcap', name: '爽局破万', count: -3, stacks: 72500, active: true },
          ],
        },
        2: {
          shopLevel: 6,
          deployed: [
            {
              name: '玛恩纳',
              charId: 'char_4064_mlynar',
              tier: 6,
              isGolden: false,
              position: 131075,
              posMeta: [2, 0],
              equipNames: ['重铸之刃'],
            },
          ],
          bench: [],
          activeBonds: [{ bondId: 'bond_kazimierz', name: '卡西米尔', count: 4, stacks: 18, active: true }],
        },
      },
    };

    const rec = await buildAiTraceFromDesktopRecord(entry, { ignoreDedupe: true });
    assert.ok(rec);
    const r14 = rec.rounds.find(r => r.r === 14);
    assert.ok(r14?.boards);
    assert.deepEqual(Object.keys(r14.boards).sort(), ['1', '2']);
    assert.equal(r14.boards['1'].length, 64);
    assert.equal(r14.boards['1'][0][0], longCharId.slice(0, 48));
    assert.equal(r14.boards['1'][0][1], 65536);
    assert.equal(r14.boards['1'][0][2], 0);
    assert.equal(r14.boards['1'][0][3], 1);
    assert.equal(r14.boards['1'][0][4].length, 24);
    assert.equal(String(r14.boards['1'][0][4][0]).length, 48);
    // Unit with undefined position/posMeta falls back to [-1, 0, 0] and filters empty equip string
    assert.deepEqual(r14.boards['1'][1], ['char_unit_1', -1, 0, 0, ['精锐徽章']]);
    assert.deepEqual(r14.boards['2'], [['char_4064_mlynar', 131075, 2, 0, ['重铸之刃']]]);

    assert.ok(r14.bonds);
    assert.deepEqual(r14.bonds['1'], [
      [longBondId.slice(0, 48), 1500, 65535],
      ['bond_overcap', 65535, 0],
    ]);
    assert.deepEqual(r14.bonds['2'], [['bond_kazimierz', 18, 4]]);
    assertZeroPii(rec, ['SecretDoc', 'TeammateAlpha']);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});

test('buildAiTraceFromMobileCapture extracts boards and bonds from round_lineups and terminal lineups fallback', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const cap: MobileCaptureState = {
      running: true,
      status: 'running',
      message: 'ok',
      packets: 100,
      messages: 50,
      matchSerial: 12,
      round: 14,
      phase: 'end',
      selfSeat: 2,
      selfHp: 21,
      bossHp: 0,
      bossTotalDamage: 320000,
      bansConfirmed: true,
      banned_bonds: ['bond_laterano'],
      bannedCovenants: ['拉特兰'],
      mode_id: 'mode_multi_abyss',
      stage_id: 'act3autochess_m07',
      boss_id: 'boss_beta',
      hidden_boss_id: '',
      defeatedBossRounds: [14],
      round_lineups: {
        '10': {
          '2': {
            shop_level: 5,
            deployed: [
              { char_id: 'char_1035_wisdel', position: 65540, pos_meta: [1, 0], equip_names: ['冲击装填'] },
            ],
            active_bonds: [{ bond_id: 'bond_sarkaz', stacks: 1200, count: 6, active: true }],
          },
        },
      },
      lineups: {
        '2': {
          skill_id: 'chess_skill_kal',
          deployed: [
            { char_id: 'char_003_kalts', position: 131076, pos_meta: [3, 1], equip_ids: [4012, 4019] },
          ],
          active_bonds: [{ bond_id: 'bond_rhodes', stacks: 75000, count: -1, active: true }],
        },
      },
      seats: [{ seat: 2, name: '机密手机昵称', hp: 21, isSelf: true, leaked: 0, assisted: 1, covered: 0, escaped: 0, shopLevel: 6 }],
      rounds: [{ round: 14, totalLeaks: 0, totalAssisted: 1, totalEscaped: 0, seats: [{ seat: 2, leaked: 0, assisted: 1, covered: 0, escaped: 0 }], enemies: [] }],
      forecastRound: 14,
      forecastEnemies: [],
      forecastText: '',
      leak: { round: 14, totalLeaks: 0, assistKills: 1, uncoveredLeaks: 0, summary: '', enemies: [] },
      updatedAt: 1765001234567,
    };
    const bridge = parseMobilePrepTraceBridgeJson(JSON.stringify({
      matchSerial: 12,
      prep_trace: makePrepFrames(5, 1),
    }));
    const rec = await buildAiTraceFromMobileCapture(cap, 1765001200000, bridge, { ignoreDedupe: true });
    assert.ok(rec);
    const r10 = rec.rounds.find(r => r.r === 10);
    assert.deepEqual(r10?.boards, { '2': [['char_1035_wisdel', 65540, 1, 0, ['冲击装填']]] });
    assert.deepEqual(r10?.bonds, { '2': [['bond_sarkaz', 1200, 6]] });
    const r14 = rec.rounds.find(r => r.r === 14);
    assert.deepEqual(r14?.boards, { '2': [['char_003_kalts', 131076, 3, 1, [4012, 4019]]] });
    assert.deepEqual(r14?.bonds, { '2': [['bond_rhodes', 65535, 0]] });
    assertZeroPii(rec, ['机密手机昵称']);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});

test('needsDesktopTelemetryDispatch allows aiTrace independently even when /meta was already submitted', () => {
  // Meta already sent on R14 settlement before prepTrace arrived -> later snapshot with prepTrace must still dispatch aiTrace
  const res1 = needsDesktopTelemetryDispatch({
    key: 'report-1',
    prepTraceLength: 18,
    metaSubmitted: true,
    metaInFlight: false,
    aiTraceEnabled: true,
    aiTraceAttempted: false,
  });
  assert.deepEqual(res1, { needsMeta: false, needsAiTrace: true });

  // Meta still in flight when prepTrace arrives -> aiTrace still eligible
  const res2 = needsDesktopTelemetryDispatch({
    key: 'report-1',
    prepTraceLength: 3,
    metaSubmitted: false,
    metaInFlight: true,
    aiTraceEnabled: true,
    aiTraceAttempted: false,
  });
  assert.deepEqual(res2, { needsMeta: false, needsAiTrace: true });

  // Both already handled -> skip
  const res3 = needsDesktopTelemetryDispatch({
    key: 'report-1',
    prepTraceLength: 18,
    metaSubmitted: true,
    metaInFlight: false,
    aiTraceEnabled: true,
    aiTraceAttempted: true,
  });
  assert.deepEqual(res3, { needsMeta: false, needsAiTrace: false });

  // prepTrace < 3 frames and meta already submitted -> skip
  const res4 = needsDesktopTelemetryDispatch({
    key: 'report-1',
    prepTraceLength: 2,
    metaSubmitted: true,
    metaInFlight: false,
    aiTraceEnabled: true,
    aiTraceAttempted: false,
  });
  assert.deepEqual(res4, { needsMeta: false, needsAiTrace: false });
});

test('extreme late-game desktop & mobile traces (eq=150, p=110, sh=40, slot=200, negative position, control chars, bd=65535) pass Worker validateTraceRecordV1', async () => {
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const makeExtremeFrames = (): PrepTraceFrame[] => Array.from({ length: 4 }, (_, idx) => ({
      s: idx + 1,
      r: 12 + Math.min(3, idx),
      t: idx === 3 ? 999_999_999 : idx * 1500,
      lv: 6,
      c: 1_500_000,
      fr: 50_000,
      rq: 2_000_000,
      gt: 150_000,
      sr: 150_000,
      sk: idx === 0
        ? ([1, -3_000_000_000, 3_000_000_000, 0, 99] as [number, number, number, number, number])
        : ([1, 2, 3] as unknown as [number, number, number, number, number]),
      sh: Array.from({ length: 40 }, (_, j) => [
        j === 0 ? 200 : (j === 1 ? 500 : j - 2),
        j === 0 ? 2000 : -5,
        j === 0 ? 3_000_000_000 : 1000 + j,
        j % 2,
      ] as [number, number, number, number]),
      p: Array.from({ length: 110 }, (_, j) => [
        j === 0 ? -3_000_000_000 : 100 + j,
        2000 + j,
        j === 0 ? -65537 : (j === 1 ? -3_000_000_000 : 65536 + j),
        j === 0 ? -5000 : 200_000,
        j === 1 ? 200_000 : -5000,
        Array.from({ length: 30 }, (_, k) => (k === 0 ? 3_000_000_000 : 4000 + k)),
      ] as [number, number, number, number, number, number[]]),
      eq: Array.from({ length: 150 }, (_, j) => [
        j === 0 ? -3_000_000_000 : 5000 + j,
        j === 1 ? 3_000_000_000 : 6000 + j,
      ] as [number, number]),
      bd: idx === 2
        ? []
        : Array.from({ length: 55 }, (_, j) => [
            j === 0 ? -500 : j,
            j === 0 ? 65535 : 90000,
            j === 1 ? -10 : 80000,
          ] as [number, number, number]),
    }));

    // Direct sanitizePrepTraceForSubmit edge scalar verification (r=0, lv=10, gt=-1, sr=-1, sk length != 5 omitted, empty bd omitted)
    const directSanitized = sanitizePrepTraceForSubmit([
      {
        s: 9999,
        r: -5,
        t: -20,
        lv: 12,
        c: -99,
        fr: -5,
        rq: -5,
        gt: -5,
        sr: -5,
        sk: [1, 2] as unknown as [number, number, number, number, number],
        sh: [],
        p: [],
        eq: [],
        bd: [],
      },
    ]);
    assert.equal(directSanitized[0].s, 800);
    assert.equal(directSanitized[0].r, 0);
    assert.equal(directSanitized[0].t, 0);
    assert.equal(directSanitized[0].lv, 10);
    assert.equal(directSanitized[0].c, -1);
    assert.equal(directSanitized[0].fr, 0);
    assert.equal(directSanitized[0].rq, 0);
    assert.equal(directSanitized[0].gt, -1);
    assert.equal(directSanitized[0].sr, -1);
    assert.equal('sk' in directSanitized[0], false, 'invalid sk length must be omitted');
    assert.equal('bd' in directSanitized[0], false, 'empty bd must be omitted');

    // 1. Desktop extreme late-game record
    const extremeFrames = makeExtremeFrames();
    const desktopEntry = makeDesktopRecord({ key: 'run1:extreme', prepFrames: extremeFrames });
    desktopEntry.report.stageId = 'act3\x00autochess_\x1fm04\x7f';
    desktopEntry.report.boss = 'boss_\x07alpha\x9f';
    desktopEntry.report.hiddenBoss = 'hidden_\x01boss';
    desktopEntry.report.lineups = {
      1: {
        ...desktopEntry.report.lineups[1],
        skillId: 'chess_skill_\x00w\x1b',
      },
    };
    desktopEntry.report.bannedBonds = Array.from({ length: 55 }, (_, i) => `bond_\x00${i}_${'a'.repeat(70)}`);
    desktopEntry.report.roundLineups = {
      14: {
        1: {
          shopLevel: 6,
          deployed: Array.from({ length: 70 }, (_, j) => ({
            name: `干员${j}`,
            charId: `char_\x00unit_${j}`,
            tier: 6,
            isGolden: false,
            position: j === 0 ? -65537 : (j === 1 ? -3_000_000_000 : 65536 + j),
            posMeta: [-5000, 200_000] as [number, number],
            equipNames: Array.from({ length: 30 }, (_, k) => `eq_\x07${k}`),
          })),
          bench: [],
          activeBonds: Array.from({ length: 55 }, (_, j) => ({
            bondId: `bond_\x07${j}`,
            name: `盟约${j}`,
            stacks: j === 0 ? 65535 : 90000,
            count: 90000,
            active: true,
          })),
        },
      },
    };

    const desktopTrace = await buildAiTraceFromDesktopRecord(desktopEntry, { ignoreDedupe: true });
    assert.ok(desktopTrace);
    const validatedDesktop = validateTraceRecordV1(desktopTrace) as TraceRecordV1;
    assert.equal(validatedDesktop.stageId, 'act3autochess_m04');
    assert.equal(validatedDesktop.bossId, 'boss_alpha');
    assert.equal(validatedDesktop.hiddenBossId, 'hidden_boss');
    assert.equal(validatedDesktop.strategistId, 'chess_skill_w');
    assert.equal(validatedDesktop.bannedBonds.length, 48);
    assert.equal(validatedDesktop.bannedBonds[0].length, 64);
    assert.equal(validatedDesktop.prepTrace[0].sh.length, 32);
    assert.equal(validatedDesktop.prepTrace[0].sh[0][0], 200);
    assert.equal(validatedDesktop.prepTrace[0].sh[1][0], 255);
    assert.equal(validatedDesktop.prepTrace[0].p.length, 96);
    assert.equal(validatedDesktop.prepTrace[0].p[0][2], -65537);
    assert.equal(validatedDesktop.prepTrace[0].p[0][5].length, 24);
    assert.equal(validatedDesktop.prepTrace[0].eq.length, 128);
    assert.equal(validatedDesktop.prepTrace[0].bd?.length, 48);
    assert.equal(validatedDesktop.prepTrace[0].bd?.[0][1], 65535);
    assert.equal(validatedDesktop.prepTrace[1].sk, undefined);
    assert.equal(validatedDesktop.prepTrace[2].bd, undefined);
    assert.equal(validatedDesktop.rounds.find(r => r.r === 14)?.boards?.['1'].length, 64);
    assert.equal(validatedDesktop.rounds.find(r => r.r === 14)?.boards?.['1'][0][1], -65537);
    assert.equal(validatedDesktop.rounds.find(r => r.r === 14)?.bonds?.['1'].length, 48);

    // 2. Mobile extreme late-game capture
    const mobileCap: MobileCaptureState = {
      running: true,
      status: 'running',
      message: 'ok',
      packets: 200,
      messages: 100,
      matchSerial: 99,
      round: 15,
      phase: 'end',
      selfSeat: 1,
      selfHp: 18,
      bossHp: 0,
      bossTotalDamage: 500000,
      bansConfirmed: true,
      banned_bonds: Array.from({ length: 55 }, (_, i) => `bond_\x01m_${i}_${'k'.repeat(70)}`),
      bannedCovenants: [],
      mode_id: 'mode_multi_abyss',
      stage_id: 'act3\x00mobile_\x1fm09',
      boss_id: 'boss_\x08gamma\x7f',
      hidden_boss_id: 'hidden_\x02g',
      defeatedBossRounds: [14, 15],
      round_lineups: {
        15: {
          '1': {
            shop_level: 6,
            deployed: Array.from({ length: 70 }, (_, j) => ({
              char_id: `char_\x00m_${j}`,
              position: j === 0 ? -4096 : 65536 + j,
              pos_meta: [-2000, 150_000],
              equip_names: Array.from({ length: 30 }, (_, k) => `meq_\x00${k}`),
            })),
            active_bonds: Array.from({ length: 55 }, (_, j) => ({
              bond_id: `mbond_\x02${j}`,
              stacks: 65535 + j,
              count: 70000,
              active: true,
            })),
          },
        },
      },
      lineups: {
        '1': { skill_id: 'skill_\x00mobile\x9f' },
      },
      seats: [{ seat: 1, name: '机密手机昵称', hp: 18, isSelf: true, leaked: 0, assisted: 2, covered: 0, escaped: 0, shopLevel: 6 }],
      rounds: [{ round: 15, totalLeaks: 0, totalAssisted: 2, totalEscaped: 0, seats: [{ seat: 1, leaked: 0, assisted: 2, covered: 0, escaped: 0 }], enemies: [] }],
      forecastRound: 15,
      forecastEnemies: [],
      forecastText: '',
      leak: { round: 15, totalLeaks: 0, assistKills: 2, uncoveredLeaks: 0, summary: '', enemies: [] },
      updatedAt: 1765009999999,
    };
    const mobileBridge = parseMobilePrepTraceBridgeJson(JSON.stringify({
      matchSerial: 99,
      prep_trace: makeExtremeFrames(),
    }));
    const mobileTrace = await buildAiTraceFromMobileCapture(mobileCap, 1765009900000, mobileBridge, { ignoreDedupe: true });
    assert.ok(mobileTrace);
    const validatedMobile = validateTraceRecordV1(mobileTrace) as TraceRecordV1;
    assert.equal(validatedMobile.stageId, 'act3mobile_m09');
    assert.equal(validatedMobile.bossId, 'boss_gamma');
    assert.equal(validatedMobile.hiddenBossId, 'hidden_g');
    assert.equal(validatedMobile.strategistId, 'skill_mobile');
    assert.equal(validatedMobile.bannedBonds.length, 48);
    assert.equal(validatedMobile.prepTrace[0].eq.length, 128);
    assert.equal(validatedMobile.prepTrace[0].p.length, 96);
    assert.equal(validatedMobile.prepTrace[0].sh.length, 32);
    assert.equal(validatedMobile.rounds.find(r => r.r === 15)?.boards?.['1'].length, 64);
    assert.equal(validatedMobile.rounds.find(r => r.r === 15)?.boards?.['1'][0][1], -4096);
    assert.equal(validatedMobile.rounds.find(r => r.r === 15)?.bonds?.['1'].length, 48);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: origLS, configurable: true });
  }
});
