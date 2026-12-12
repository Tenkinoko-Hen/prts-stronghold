import { hashClientIp } from './cryptoAuth.mjs';
import { isSuperAdminUser, resolveSessionUser } from './plazaRoutes.mjs';

const CORS = { 'Access-Control-Allow-Origin': '*' };
const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

const DEFAULT_MAX_DAILY_BATCHES = 2000;
const DEFAULT_MAX_MONTHLY_CLASS_A = 80000;
const DEFAULT_MAX_BODY_BYTES = 393216;
const DEFAULT_MAX_DECOMPRESSED_BYTES = 2097152;
const DEFAULT_MAX_RECORDS_PER_BATCH = 10;
const DEFAULT_MAX_DAILY_BATCHES_PER_IP = 24;

const MAX_FRAME_COUNT = 800;
const MIN_FRAME_COUNT = 3;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const MAX_RELATIVE_TIME_MS = 86_400_000; // 24h cap rejects accidental wall-clock Unix timestamps
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;
const TRACE_ID_RE = /^[0-9a-f]{32}$/i;
const MODE_ID_RE = /^[a-z0-9_]{3,40}$/;
const CATALOG_SLUG_RE = /^[a-z0-9_-]{2,24}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const OBJECT_KEY_RE = /^v1\/[a-z0-9_-]{2,24}\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9._-]{4,120}\.ndjson\.gz$/;

const EXCLUDED_MODES = new Set(['mode_training_2', 'mode_solo_stage']);
const SEAT_KEYS = new Set(['1', '2', '3', '4']);

const TOP_KEYS = new Set([
  'v',
  'traceId',
  'catalogVersion',
  'playType',
  'modeId',
  'stageId',
  'bossId',
  'hiddenBossId',
  'bannedBonds',
  'selfSeat',
  'strategistId',
  'maxRound',
  'clearedR14',
  'clearedR15',
  'prepTraceTruncated',
  'prepTrace',
  'rounds',
]);

const FRAME_KEYS = new Set([
  's', 'r', 't', 'lv', 'c', 'fr', 'rq', 'gt', 'sr', 'sk', 'sh', 'p', 'eq', 'bd',
]);

const ROUND_KEYS = new Set(['r', 'hp', 'leaks', 'bossDmg', 'boards', 'bonds']);

const FORBIDDEN_PII_KEYS = new Set([
  'players',
  'player',
  'accounts',
  'account',
  'nickname',
  'nick',
  'playername',
  'player_name',
  'uid',
  'userid',
  'user_id',
  'ip',
  'clientip',
  'client_ip',
  'email',
  'phone',
  'roomid',
  'room_id',
  'path',
  'filepath',
  'file_path',
  'timestamp',
  'wallclock',
  'wall_clock',
]);

class TraceHttpError extends Error {
  constructor(status, code, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function jsonReply(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { ...CORS, ...PRIVATE_NO_STORE, ...headers } });
}

function positiveIntEnv(raw, fallback) {
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : fallback;
}

function getChanges(res) {
  return Number(res?.meta?.changes ?? res?.changes ?? 0);
}

async function timingSafeBearerEqual(header, token) {
  if (!token || !header) return false;
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all(
    [header, `Bearer ${token}`].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))),
  );
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(actual, expected);
  }
  const left = new Uint8Array(actual);
  const right = new Uint8Array(expected);
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function requireSuperAdmin(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'unauthorized' };
  }
  if (env.ADMIN_TOKEN && await timingSafeBearerEqual(authHeader, env.ADMIN_TOKEN)) {
    return { ok: true, mode: 'admin_token' };
  }
  if (env.DB) {
    const user = await resolveSessionUser(request, env);
    if (user) {
      if (isSuperAdminUser(user, env)) {
        return { ok: true, mode: 'super_admin_session', user };
      }
      return { ok: false, status: 403, error: 'forbidden' };
    }
  }
  return { ok: false, status: 401, error: 'unauthorized' };
}

function failSchema(detail = 'invalid_schema') {
  throw new TraceHttpError(400, 'invalid_schema', detail);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertNoForbiddenPiiKeys(value, depth = 0) {
  if (depth > 10 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenPiiKeys(value[i], depth + 1);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_PII_KEYS.has(lower)) {
      failSchema(`forbidden_key:${lower}`);
    }
    assertNoForbiddenPiiKeys(value[key], depth + 1);
  }
}

function assertAllowedKeys(obj, allowed, scope = 'object') {
  if (!isPlainObject(obj)) failSchema(`${scope}_expected_object`);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) failSchema(`${scope}_unexpected_key`);
  }
}

function readCleanString(value, minLen, maxLen, field = 'string') {
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) failSchema(`${field}_invalid_string`);
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) failSchema(`${field}_length`);
  return trimmed;
}

function readIntInRange(value, min, max, field = 'int') {
  if (!Number.isInteger(value) || value < min || value > max) failSchema(`${field}_out_of_range`);
  return value;
}

function readFiniteNumber(value, min = -1e9, max = 1e9, field = 'number') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    failSchema(`${field}_out_of_range`);
  }
  return value;
}

function readScalarId(value, field = 'scalar_id') {
  if (Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX) return value;
  if (typeof value === 'string' && !CONTROL_CHAR_RE.test(value)) {
    const trimmed = value.trim();
    if (trimmed.length >= 1 && trimmed.length <= 48) return trimmed;
  }
  failSchema(`${field}_invalid`);
}

function normalizeCatalogVersion(raw) {
  const clean = readCleanString(raw, 2, 48, 'catalog_version').toLowerCase();
  if (clean === 'act3autochess-v3_1_1' || clean === 'seq1') return 'seq1';
  if (clean === 'act3autochess-v3_1' || clean === 'seq0') return 'seq0';
  if (!CATALOG_SLUG_RE.test(clean)) failSchema('invalid_catalog_version');
  return clean;
}

function validatePrepTraceFrame(raw) {
  assertAllowedKeys(raw, FRAME_KEYS, 'frame');
  const frame = {
    s: readIntInRange(raw.s, 1, MAX_FRAME_COUNT, 'frame_s'),
    r: readIntInRange(raw.r, 0, 15, 'frame_r'),
    t: readIntInRange(raw.t, 0, MAX_RELATIVE_TIME_MS, 'frame_t'),
    lv: readIntInRange(raw.lv, 0, 10, 'frame_lv'),
    c: readIntInRange(raw.c, -1, 999_999, 'frame_c'),
    fr: readIntInRange(raw.fr, 0, 9999, 'frame_fr'),
    rq: readIntInRange(raw.rq, 0, 999_999, 'frame_rq'),
    gt: readIntInRange(raw.gt, -1, 99_999, 'frame_gt'),
    sr: readIntInRange(raw.sr, -1, 99_999, 'frame_sr'),
  };

  if (raw.sk !== undefined) {
    if (!Array.isArray(raw.sk) || raw.sk.length !== 5) failSchema('frame_sk_len');
    frame.sk = raw.sk.map(v => readIntInRange(v, INT32_MIN, INT32_MAX, 'frame_sk_item'));
  }

  if (raw.sh !== undefined) {
    if (!Array.isArray(raw.sh) || raw.sh.length > 32) failSchema('frame_sh_len');
    frame.sh = raw.sh.map(item => {
      if (!Array.isArray(item) || item.length !== 4) failSchema('frame_sh_item_len');
      return [
        readIntInRange(item[0], -1, 255, 'frame_sh_slot'),
        readIntInRange(item[1], -1, 999, 'frame_sh_cost'),
        readScalarId(item[2], 'frame_sh_id'),
        readIntInRange(item[3], 0, 1, 'frame_sh_flag'),
      ];
    });
  }

  if (raw.p !== undefined) {
    if (!Array.isArray(raw.p) || raw.p.length > 96) failSchema('frame_p_len');
    frame.p = raw.p.map(item => {
      if (!Array.isArray(item) || item.length !== 6) failSchema('frame_p_item_len');
      const equipIds = item[5];
      if (!Array.isArray(equipIds) || equipIds.length > 24) failSchema('frame_p_equips_len');
      return [
        readScalarId(item[0], 'frame_p_inst'),
        readScalarId(item[1], 'frame_p_chess'),
        readIntInRange(item[2], INT32_MIN, INT32_MAX, 'frame_p_pos'),
        readIntInRange(item[3], -1000, 99_999, 'frame_p_stat0'),
        readIntInRange(item[4], -1000, 99_999, 'frame_p_stat1'),
        equipIds.map(v => readScalarId(v, 'frame_p_equip_id')),
      ];
    });
  }

  if (raw.eq !== undefined) {
    if (!Array.isArray(raw.eq) || raw.eq.length > 128) failSchema('frame_eq_len');
    frame.eq = raw.eq.map(item => {
      if (!Array.isArray(item) || item.length !== 2) failSchema('frame_eq_item_len');
      return [
        readScalarId(item[0], 'frame_eq_inst'),
        readScalarId(item[1], 'frame_eq_id'),
      ];
    });
  }

  if (raw.bd !== undefined) {
    if (!Array.isArray(raw.bd) || raw.bd.length > 48) failSchema('frame_bd_len');
    frame.bd = raw.bd.map(item => {
      if (!Array.isArray(item) || item.length !== 3) failSchema('frame_bd_item_len');
      return [
        readScalarId(item[0], 'frame_bd_id'),
        readIntInRange(item[1], 0, 65_535, 'frame_bd_stacks'),
        readIntInRange(item[2], 0, 65_535, 'frame_bd_count'),
      ];
    });
  }

  return frame;
}

function validateSeatNumberMap(raw, field = 'round_seat_map') {
  if (!isPlainObject(raw)) failSchema(`${field}_expected_object`);
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!SEAT_KEYS.has(key)) failSchema(`${field}_invalid_seat_key`);
    out[key] = readFiniteNumber(raw[key], -1e9, 1e12, `${field}_val`);
  }
  return out;
}

function validateSeatBoardsMap(raw) {
  if (!isPlainObject(raw)) failSchema('round_boards_expected_object');
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!SEAT_KEYS.has(key)) failSchema('round_boards_invalid_seat_key');
    const list = raw[key];
    if (!Array.isArray(list) || list.length > 64) failSchema('round_boards_len');
    out[key] = list.map(entry => {
      if (!Array.isArray(entry) || entry.length !== 5) failSchema('round_boards_entry_len');
      const eqs = entry[4];
      if (!Array.isArray(eqs) || eqs.length > 24) failSchema('round_board_equips_len');
      return [
        readScalarId(entry[0], 'round_board_chess'),
        readIntInRange(entry[1], INT32_MIN, INT32_MAX, 'round_board_pos'),
        readIntInRange(entry[2], -1000, 99_999, 'round_board_stat0'),
        readIntInRange(entry[3], -1000, 99_999, 'round_board_stat1'),
        eqs.map(v => readScalarId(v, 'round_board_equip_id')),
      ];
    });
  }
  return out;
}

function validateSeatBondsMap(raw) {
  if (!isPlainObject(raw)) failSchema('round_bonds_expected_object');
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!SEAT_KEYS.has(key)) failSchema('round_bonds_invalid_seat_key');
    const list = raw[key];
    if (!Array.isArray(list) || list.length > 48) failSchema('round_bonds_len');
    out[key] = list.map(entry => {
      if (!Array.isArray(entry) || entry.length !== 3) failSchema('round_bonds_entry_len');
      return [
        readScalarId(entry[0], 'round_bond_id'),
        readIntInRange(entry[1], 0, 65_535, 'round_bond_stacks'),
        readIntInRange(entry[2], 0, 65_535, 'round_bond_count'),
      ];
    });
  }
  return out;
}

function validateRoundRecord(raw) {
  assertAllowedKeys(raw, ROUND_KEYS, 'round');
  const out = { r: readIntInRange(raw.r, 1, 15, 'round_r') };
  if (raw.hp !== undefined) out.hp = validateSeatNumberMap(raw.hp, 'round_hp');
  if (raw.leaks !== undefined) out.leaks = validateSeatNumberMap(raw.leaks, 'round_leaks');
  if (raw.bossDmg !== undefined) out.bossDmg = validateSeatNumberMap(raw.bossDmg, 'round_boss_dmg');
  if (raw.boards !== undefined) out.boards = validateSeatBoardsMap(raw.boards);
  if (raw.bonds !== undefined) out.bonds = validateSeatBondsMap(raw.bonds);
  return out;
}

export function validateTraceRecordV1(raw) {
  assertNoForbiddenPiiKeys(raw);
  assertAllowedKeys(raw, TOP_KEYS, 'top');

  if (raw.v !== 1) failSchema('invalid_version');
  if (typeof raw.traceId !== 'string' || !TRACE_ID_RE.test(raw.traceId)) failSchema('invalid_trace_id');
  const catalogVersion = normalizeCatalogVersion(raw.catalogVersion);
  if (raw.playType !== 'ally' && raw.playType !== 'solo') failSchema('invalid_play_type');
  if (typeof raw.modeId !== 'string' || !MODE_ID_RE.test(raw.modeId) || EXCLUDED_MODES.has(raw.modeId)) {
    failSchema('invalid_mode_id');
  }

  const stageId = readCleanString(raw.stageId ?? '', 0, 128, 'stage_id');
  const bossId = readCleanString(raw.bossId ?? '', 0, 128, 'boss_id');
  const hiddenBossId = readCleanString(raw.hiddenBossId ?? '', 0, 128, 'hidden_boss_id');
  const strategistId = readCleanString(raw.strategistId ?? '', 0, 128, 'strategist_id');

  if (!Array.isArray(raw.bannedBonds) || raw.bannedBonds.length > 48) failSchema('banned_bonds_len');
  const bannedBonds = raw.bannedBonds.map(item => readCleanString(item, 1, 64, 'banned_bond_item'));

  const selfSeat = readIntInRange(raw.selfSeat, 1, 4, 'self_seat');
  const maxRound = readIntInRange(raw.maxRound, 6, 15, 'max_round');
  if (typeof raw.clearedR14 !== 'boolean' || typeof raw.clearedR15 !== 'boolean') {
    failSchema('invalid_cleared_flags');
  }
  if (raw.prepTraceTruncated !== undefined && typeof raw.prepTraceTruncated !== 'boolean') {
    failSchema('invalid_truncated_flag');
  }

  if (!Array.isArray(raw.prepTrace) || raw.prepTrace.length < MIN_FRAME_COUNT || raw.prepTrace.length > MAX_FRAME_COUNT) {
    failSchema('invalid_prep_trace_length');
  }
  const prepTrace = raw.prepTrace.map(validatePrepTraceFrame);

  if (!Array.isArray(raw.rounds) || raw.rounds.length > 20) failSchema('invalid_rounds');
  const rounds = raw.rounds.map(validateRoundRecord);

  const normalized = {
    v: 1,
    traceId: raw.traceId.toLowerCase(),
    catalogVersion,
    playType: raw.playType,
    modeId: raw.modeId,
    stageId,
    bossId,
    hiddenBossId,
    bannedBonds,
    selfSeat,
    strategistId,
    maxRound,
    clearedR14: raw.clearedR14,
    clearedR15: raw.clearedR15,
    prepTrace,
    rounds,
  };
  if (raw.prepTraceTruncated === true) {
    normalized.prepTraceTruncated = true;
  }
  return normalized;
}

async function readBytesWithLimit(request, maxBytes) {
  const contentLen = request.headers.get('Content-Length');
  if (contentLen !== null) {
    const parsed = Number(contentLen);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new TraceHttpError(400, 'invalid_content_length');
    }
    if (parsed > maxBytes) {
      throw new TraceHttpError(413, 'payload_too_large');
    }
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new TraceHttpError(400, 'invalid_schema', 'empty_body');
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new TraceHttpError(413, 'payload_too_large');
    }
    chunks.push(value);
  }
  if (total === 0) {
    throw new TraceHttpError(400, 'invalid_schema', 'empty_body');
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function gunzipWithLimit(compressedBytes, maxBytes) {
  if (compressedBytes.byteLength < 2 || compressedBytes[0] !== 0x1f || compressedBytes[1] !== 0x8b) {
    throw new TraceHttpError(400, 'invalid_gzip');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const writePromise = (async () => {
    try {
      await writer.write(compressedBytes);
      await writer.close();
    } catch {
      // Handled via read side error or early reader.cancel() on zip bomb truncation.
    }
  })();

  const chunks = [];
  let total = 0;
  let overflowed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        overflowed = true;
        await reader.cancel().catch(() => {});
        await writer.abort().catch(() => {});
        throw new TraceHttpError(413, 'decompressed_too_large');
      }
      chunks.push(value);
    }
  } catch (err) {
    await writePromise.catch(() => {});
    if (err instanceof TraceHttpError) throw err;
    if (overflowed) throw new TraceHttpError(413, 'decompressed_too_large');
    throw new TraceHttpError(400, 'invalid_gzip');
  }
  await writePromise.catch(() => {});

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function gzipBytes(plainBytes) {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  const writePromise = (async () => {
    await writer.write(plainBytes);
    await writer.close();
  })();

  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function consumeQuota(db, actorId, bucket, cap) {
  const numericCap = Number(cap);
  if (!Number.isFinite(numericCap) || numericCap <= 0) return false;
  const res = await db
    .prepare(
      `INSERT INTO rate_limits(actor_id, bucket, count)
       VALUES (?, ?, 1)
       ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1 WHERE count < ?`,
    )
    .bind(actorId, bucket, numericCap)
    .run();
  return getChanges(res) > 0;
}

export async function handleSubmitAiTraces(request, env) {
  if (!env.AI_TRACES || typeof env.AI_TRACES.put !== 'function') {
    return jsonReply({ ok: true, accepted: 0, disabled: true }, 202);
  }

  const maxBodyBytes = positiveIntEnv(env.MAX_TRACE_BODY_BYTES, DEFAULT_MAX_BODY_BYTES);
  const maxDecompressedBytes = positiveIntEnv(env.MAX_TRACE_DECOMPRESSED_BYTES, DEFAULT_MAX_DECOMPRESSED_BYTES);
  const maxRecords = positiveIntEnv(env.MAX_TRACE_RECORDS_PER_BATCH, DEFAULT_MAX_RECORDS_PER_BATCH);

  let rawBytes;
  let plainBytes;
  let records;
  try {
    rawBytes = await readBytesWithLimit(request, maxBodyBytes);
    const encoding = (request.headers.get('Content-Encoding') || '').trim().toLowerCase();
    if (!encoding || encoding === 'identity') {
      if (rawBytes.byteLength > maxDecompressedBytes) {
        throw new TraceHttpError(413, 'decompressed_too_large');
      }
      plainBytes = rawBytes;
    } else if (encoding === 'gzip' || encoding === 'x-gzip') {
      plainBytes = await gunzipWithLimit(rawBytes, maxDecompressedBytes);
    } else {
      throw new TraceHttpError(400, 'unsupported_encoding');
    }

    let ndjsonText;
    try {
      ndjsonText = new TextDecoder('utf-8', { fatal: true }).decode(plainBytes);
    } catch {
      failSchema('invalid_utf8');
    }

    const lines = ndjsonText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);

    if (lines.length < 1 || lines.length > maxRecords) {
      failSchema('invalid_batch_count');
    }

    records = [];
    for (const line of lines) {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        failSchema('invalid_json_line');
      }
      records.push(validateTraceRecordV1(parsed));
    }
  } catch (err) {
    if (err instanceof TraceHttpError) {
      console.warn('[ai-traces] reject', {
        status: err.status,
        code: err.code,
        detail: err.message,
        cl: request.headers.get('Content-Length') || '',
        ce: request.headers.get('Content-Encoding') || '',
      });
      return jsonReply({ ok: false, error: err.code }, err.status);
    }
    throw err;
  }

  const now = new Date();
  const iso = now.toISOString();
  const dayUtc = iso.slice(0, 10);
  const monthUtc = iso.slice(0, 7);
  const hourUtc = iso.slice(11, 13);

  if (env.DB) {
    const ipHash = await hashClientIp(request, env);
    const dailyIpCap = positiveIntEnv(env.MAX_DAILY_TRACE_BATCHES_PER_IP, DEFAULT_MAX_DAILY_BATCHES_PER_IP);
    const dailyGlobalCap = positiveIntEnv(env.MAX_DAILY_TRACE_BATCHES, DEFAULT_MAX_DAILY_BATCHES);
    const monthlyClassACap = positiveIntEnv(env.MAX_MONTHLY_TRACE_CLASS_A, DEFAULT_MAX_MONTHLY_CLASS_A);

    const ipOk = await consumeQuota(env.DB, ipHash, `ai_trace_day:${dayUtc}`, dailyIpCap);
    if (!ipOk) {
      return jsonReply({ ok: true, accepted: 0, throttled: true, reason: 'ip_daily_cap' }, 202);
    }

    const dayOk = await consumeQuota(env.DB, 'ai_trace_global', `ai_trace_day:${dayUtc}`, dailyGlobalCap);
    if (!dayOk) {
      return jsonReply({ ok: true, accepted: 0, throttled: true, reason: 'daily_cap_reached' }, 202);
    }

    const monthOk = await consumeQuota(env.DB, 'ai_trace_global', `ai_trace_month:${monthUtc}`, monthlyClassACap);
    if (!monthOk) {
      return jsonReply({ ok: true, accepted: 0, throttled: true, reason: 'monthly_cap_reached' }, 202);
    }
  }

  const catalog = records[0].catalogVersion;
  const normalizedNdjson = `${records.map(r => JSON.stringify(r)).join('\n')}\n`;
  const gzPayload = await gzipBytes(new TextEncoder().encode(normalizedNdjson));
  const batchKey = `v1/${catalog}/${dayUtc}/${hourUtc}-${crypto.randomUUID()}.ndjson.gz`;

  await env.AI_TRACES.put(batchKey, gzPayload, {
    httpMetadata: {
      contentType: 'application/x-ndjson',
      contentEncoding: 'gzip',
    },
    customMetadata: {
      count: String(records.length),
      catalog,
      dayUtc,
    },
  });

  return jsonReply({ ok: true, accepted: records.length, batchKey }, 200);
}

export async function handleListAiTraces(request, url, env) {
  const auth = await requireSuperAdmin(request, env);
  if (!auth.ok) {
    return jsonReply({ ok: false, error: auth.error }, auth.status);
  }
  if (!env.AI_TRACES || typeof env.AI_TRACES.list !== 'function') {
    return jsonReply({ ok: false, error: 'ai_traces_unavailable' }, 503);
  }

  const rawCatalog = (url.searchParams.get('catalog') || 'seq1').trim().toLowerCase();
  if (!CATALOG_SLUG_RE.test(rawCatalog)) {
    return jsonReply({ ok: false, error: 'invalid_catalog' }, 400);
  }

  const rawDay = (url.searchParams.get('day') || '').trim();
  if (rawDay) {
    if (!DAY_RE.test(rawDay) || Number.isNaN(Date.parse(`${rawDay}T00:00:00Z`))) {
      return jsonReply({ ok: false, error: 'invalid_day' }, 400);
    }
  }

  const rawLimit = url.searchParams.get('limit');
  let limit = 200;
  if (rawLimit !== null && rawLimit.trim() !== '') {
    const parsed = Number(rawLimit);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000) {
      return jsonReply({ ok: false, error: 'invalid_limit' }, 400);
    }
    limit = parsed;
  }

  const cursor = (url.searchParams.get('cursor') || '').trim() || undefined;
  const prefix = rawDay ? `v1/${rawCatalog}/${rawDay}/` : `v1/${rawCatalog}/`;

  const listed = await env.AI_TRACES.list({ prefix, cursor, limit });
  const rawObjects = Array.isArray(listed?.objects) ? listed.objects : [];
  let totalBytes = 0;
  const objects = rawObjects.map(obj => {
    const size = Number(obj.size ?? 0);
    totalBytes += size;
    return {
      key: String(obj.key),
      size,
      uploaded: obj.uploaded instanceof Date ? obj.uploaded.toISOString() : (obj.uploaded ?? null),
      etag: obj.etag ?? null,
      customMetadata: obj.customMetadata ?? {},
    };
  });

  return jsonReply({
    ok: true,
    prefix,
    count: objects.length,
    totalBytes,
    truncated: Boolean(listed?.truncated),
    cursor: listed?.truncated ? (listed?.cursor ?? null) : null,
    objects,
  });
}

export async function handleGetAiTraceObject(request, url, env) {
  const auth = await requireSuperAdmin(request, env);
  if (!auth.ok) {
    return jsonReply({ ok: false, error: auth.error }, auth.status);
  }
  if (!env.AI_TRACES || typeof env.AI_TRACES.get !== 'function') {
    return jsonReply({ ok: false, error: 'ai_traces_unavailable' }, 503);
  }

  const key = (url.searchParams.get('key') || '').trim();
  if (!key || key.includes('..') || !OBJECT_KEY_RE.test(key)) {
    return jsonReply({ ok: false, error: 'invalid_key' }, 400);
  }

  const obj = await env.AI_TRACES.get(key);
  if (!obj) {
    return jsonReply({ ok: false, error: 'not_found' }, 404);
  }

  const filename = key.split('/').pop() || 'trace.ndjson.gz';
  const headers = new Headers({
    ...CORS,
    ...PRIVATE_NO_STORE,
    'Content-Type': 'application/gzip',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'X-PRTS-Trace-Key': key,
  });
  if (obj.customMetadata?.count) {
    headers.set('X-PRTS-Trace-Count', String(obj.customMetadata.count));
  }
  return new Response(obj.body, { status: 200, headers });
}
