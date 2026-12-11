// 青逝痕 Tenkinoko 制作
// 爱发电 Open API 云端全自动同步（纯 JS RFC 1321 MD5 + 零浪费 Diff 写库 + Webhook 秒回 + Cron 兜底）

import { sha256Hex, timingSafeEqualBytes } from './cryptoAuth.mjs';
import { invalidateSponsorCache } from './sponsorRoutes.mjs';

const AFDIAN_QUERY_SPONSOR_URL = 'https://afdian.com/api/open/query-sponsor';
const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;
const DEFAULT_PAGE_TIMEOUT_MS = 10_000;
const DEFAULT_TOTAL_BUDGET_MS = 25_000;
const DEFAULT_WEBHOOK_COOLDOWN_MS = 15_000;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/g;
const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };
const CORS = { 'Access-Control-Allow-Origin': '*' };

const encoder = new TextEncoder();

// Standard RFC 1321 MD5 shift amounts & sine table
const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

function wordToLittleEndianHex(word) {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    out += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Pure-JS RFC 1321 MD5 (UTF-8 aware, zero Node.js dependencies for Cloudflare Workers).
 */
export function md5Hex(input) {
  const bytes = typeof input === 'string' ? encoder.encode(input) : new Uint8Array(input);
  const bitLen = bytes.length * 8;
  const paddedLen = (((bytes.length + 8) >>> 6) + 1) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const m = new Uint32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j += 1) {
      m[j] = view.getUint32(offset + j * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }

      const sum = (a + f + MD5_K[i] + m[g]) >>> 0;
      const shift = MD5_SHIFTS[i];
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  return (
    wordToLittleEndianHex(a0)
    + wordToLittleEndianHex(b0)
    + wordToLittleEndianHex(c0)
    + wordToLittleEndianHex(d0)
  );
}

export function buildAfdianSign({ token, userId, paramsJson, ts }) {
  const raw = `${String(token)}params${String(paramsJson)}ts${String(ts)}user_id${String(userId)}`;
  return md5Hex(raw);
}

export async function hashAfdianUserId(afdianUserId) {
  const clean = String(afdianUserId ?? '').trim();
  if (!clean) return undefined;
  const hex = await sha256Hex(clean);
  return `uid:${hex.slice(0, 20)}`;
}

function unixSecToIso(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  const ms = num < 1e12 ? num * 1000 : num;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function sanitizeDisplayName(raw) {
  const cleaned = String(raw ?? '').replace(CONTROL_CHAR_RE, '').trim();
  if (!cleaned) return '';
  return cleaned.length > 64 ? cleaned.slice(0, 64).trim() : cleaned;
}

export async function mapAfdianSponsorToWorkerItem(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const user = entry.user && typeof entry.user === 'object' ? entry.user : {};
  const name = sanitizeDisplayName(user.name);
  const amountNum = Number(entry.all_sum_amount);
  const amount = Number.isFinite(amountNum) ? Math.round(amountNum * 100) / 100 : 0;
  if (!name || amount <= 0 || amount > 1_000_000) return null;

  const uidKey = await hashAfdianUserId(user.user_id);
  const externalKey = uidKey || `name:${(await sha256Hex(name.toLowerCase())).slice(0, 20)}`;

  return {
    id: `afdian:${externalKey}`,
    source: 'afdian',
    externalKey,
    name,
    amount,
    firstSponsoredAt: unixSecToIso(entry.first_pay_time ?? entry.create_time),
    lastSponsoredAt: unixSecToIso(entry.last_pay_time),
  };
}

export async function fetchAfdianSponsorsFromOpenApi({
  userId,
  token,
  fetchImpl = fetch,
  nowSec = () => Math.floor(Date.now() / 1000),
  maxPages = 100,
  timeoutMs = DEFAULT_PAGE_TIMEOUT_MS,
  totalBudgetMs = DEFAULT_TOTAL_BUDGET_MS,
} = {}) {
  const cleanUserId = String(userId ?? '').trim();
  const cleanToken = String(token ?? '').trim();
  if (!cleanUserId || !cleanToken) {
    throw new Error('缺少爱发电 AFDIAN_USER_ID 或 AFDIAN_TOKEN');
  }

  const deduped = new Map();
  let totalPages = 1;
  let totalCount = 0;
  let pagesFetched = 0;
  let skipped = 0;
  const startedAt = Date.now();

  for (let page = 1; page <= totalPages && page <= maxPages; page += 1) {
    const remainingBudget = totalBudgetMs - (Date.now() - startedAt);
    if (remainingBudget <= 200) {
      throw new Error(`爱发电接口拉取超出总预算（${totalBudgetMs}ms，已完成 ${pagesFetched} 页）`);
    }
    const pageTimeout = Math.max(500, Math.min(timeoutMs, remainingBudget));
    const paramsJson = JSON.stringify({ page });
    const ts = typeof nowSec === 'function' ? nowSec() : Number(nowSec);
    const sign = buildAfdianSign({ token: cleanToken, userId: cleanUserId, paramsJson, ts });

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`爱发电接口请求超时（${pageTimeout}ms，第 ${page} 页）`)),
      pageTimeout,
    );
    let resp;
    try {
      resp = await fetchImpl(AFDIAN_QUERY_SPONSOR_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ user_id: cleanUserId, params: paramsJson, ts, sign }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!resp.ok) {
      throw new Error(`爱发电 Open API HTTP ${resp.status}（第 ${page} 页）`);
    }
    const payload = await resp.json();
    if (Number(payload?.ec) !== 200) {
      throw new Error(`爱发电 Open API 错误 ec=${payload?.ec ?? 'unknown'} em=${payload?.em ?? ''}`);
    }

    const data = payload?.data ?? {};
    const list = Array.isArray(data.list) ? data.list : [];
    totalPages = Math.max(1, Number(data.total_page ?? 1) || 1);
    totalCount = Math.max(totalCount, Number(data.total_count ?? list.length) || 0);
    pagesFetched += 1;

    for (const rawEntry of list) {
      const mapped = await mapAfdianSponsorToWorkerItem(rawEntry);
      if (!mapped) {
        skipped += 1;
        continue;
      }
      const prev = deduped.get(mapped.externalKey);
      if (!prev || mapped.amount > prev.amount || (mapped.amount === prev.amount && (mapped.lastSponsoredAt ?? '') >= (prev.lastSponsoredAt ?? ''))) {
        deduped.set(mapped.externalKey, mapped);
      }
    }

    if (list.length === 0) break;
  }

  const items = Array.from(deduped.values()).sort((a, b) => b.amount - a.amount);
  return { items, pagesFetched, totalPages, totalCount, skipped };
}

let lastWebhookSyncAtMs = 0;
let activeWebhookSyncPromise = null;

export function resetAfdianWebhookCooldownForTest() {
  lastWebhookSyncAtMs = 0;
  activeWebhookSyncPromise = null;
}

/**
 * 从爱发电 Open API 拉取赞助者并与 D1 现有 `source='afdian'` 行做 Diff 比对：
 * - 无任何字段变化时执行 0 次 D1 写入、跳过清边缘缓存；
 * - 有新增/金额变动/改名/时间戳更新/占位迁移时仅写入变更行并清理 `/v1/sponsors` 边缘缓存。
 */
export async function syncAfdianSponsorsFromOpenApi(env, requestOrOrigin = null, ctx = null, options = {}) {
  const userId = String(env?.AFDIAN_USER_ID ?? '').trim();
  const token = String(env?.AFDIAN_TOKEN ?? '').trim();
  if (!userId || !token) {
    return {
      ok: false,
      skippedUnconfigured: true,
      reason: 'afdian_unconfigured',
      pulled: 0,
      pagesFetched: 0,
      skipped: 0,
      upserted: 0,
      unchanged: 0,
      migratedPlaceholders: 0,
      totalVisible: 0,
      updatedAt: null,
    };
  }

  const fetchImpl = options.fetchImpl ?? env?.__AFDIAN_FETCH__ ?? fetch;
  const pulledRes = await fetchAfdianSponsorsFromOpenApi({
    userId,
    token,
    fetchImpl,
    nowSec: options.nowSec,
    maxPages: options.maxPages,
    timeoutMs: options.timeoutMs,
    totalBudgetMs: options.totalBudgetMs,
  });

  const existingRes = await env.DB.prepare(
    `SELECT id, external_key, display_name, amount, badge, sort_order, hidden,
            first_sponsored_at, last_sponsored_at, created_at
     FROM sponsors
     WHERE source = 'afdian'`,
  ).all();
  const existingRows = Array.isArray(existingRes?.results) ? existingRes.results : [];

  const byExternalKey = new Map();
  const placeholdersByLowerName = new Map();
  for (const row of existingRows) {
    const extKey = String(row.external_key);
    byExternalKey.set(extKey, row);
    if (extKey.startsWith('name:')) {
      const lower = String(row.display_name ?? '').toLowerCase();
      const bucket = placeholdersByLowerName.get(lower) ?? [];
      bucket.push(row);
      placeholdersByLowerName.set(lower, bucket);
    }
  }

  let upserted = 0;
  let unchanged = 0;
  let migratedPlaceholders = 0;

  for (const item of pulledRes.items) {
    const existing = byExternalKey.get(item.externalKey);
    if (existing) {
      const existingAmount = Math.round(Number(existing.amount) * 100) / 100;
      const existingFirstAt = existing.first_sponsored_at ?? null;
      const existingLastAt = existing.last_sponsored_at ?? null;
      const nextFirstAt = existingFirstAt ?? item.firstSponsoredAt ?? null;
      const nextLastAt = item.lastSponsoredAt ?? existingLastAt ?? null;

      if (
        String(existing.display_name) === item.name
        && existingAmount === item.amount
        && existingFirstAt === nextFirstAt
        && existingLastAt === nextLastAt
      ) {
        unchanged += 1;
        continue;
      }

      await env.DB.prepare(
        `UPDATE sponsors
         SET display_name = ?,
             amount = ?,
             first_sponsored_at = COALESCE(first_sponsored_at, ?),
             last_sponsored_at = COALESCE(?, last_sponsored_at),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE source = 'afdian' AND external_key = ?`,
      ).bind(
        item.name,
        item.amount,
        item.firstSponsoredAt,
        item.lastSponsoredAt,
        item.externalKey,
      ).run();
      upserted += 1;
      continue;
    }

    let inheritedBadge = '';
    let inheritedSortOrder = 0;
    let inheritedHidden = 0;
    let inheritedFirstAt = null;
    let inheritedCreatedAt = null;

    if (item.externalKey.startsWith('uid:')) {
      const lower = item.name.toLowerCase();
      const placeholders = placeholdersByLowerName.get(lower) ?? [];
      if (placeholders.length === 1) {
        const old = placeholders[0];
        inheritedBadge = String(old.badge ?? '');
        inheritedSortOrder = Number(old.sort_order ?? 0);
        inheritedHidden = Number(old.hidden ?? 0);
        inheritedFirstAt = old.first_sponsored_at ?? null;
        inheritedCreatedAt = old.created_at ?? null;
        await env.DB.prepare('DELETE FROM sponsors WHERE id = ?').bind(old.id).run();
        placeholdersByLowerName.delete(lower);
        byExternalKey.delete(String(old.external_key));
        migratedPlaceholders += 1;
      }
    }

    const insertFirstAt = item.firstSponsoredAt ?? inheritedFirstAt;
    const insertLastAt = item.lastSponsoredAt ?? null;

    await env.DB.prepare(
      `INSERT INTO sponsors (
         id, source, external_key, display_name, amount, badge, sort_order, hidden,
         first_sponsored_at, last_sponsored_at, created_at, updated_at
       ) VALUES (
         ?, 'afdian', ?, ?, ?, ?, ?, ?, ?, ?,
         COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       )
       ON CONFLICT(source, external_key) DO UPDATE SET
         display_name = excluded.display_name,
         amount = excluded.amount,
         first_sponsored_at = COALESCE(sponsors.first_sponsored_at, excluded.first_sponsored_at),
         last_sponsored_at = COALESCE(excluded.last_sponsored_at, sponsors.last_sponsored_at),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    ).bind(
      item.id,
      item.externalKey,
      item.name,
      item.amount,
      inheritedBadge,
      inheritedSortOrder,
      inheritedHidden,
      insertFirstAt,
      insertLastAt,
      inheritedCreatedAt,
    ).run();
    upserted += 1;
  }

  if (upserted > 0 || migratedPlaceholders > 0) {
    await invalidateSponsorCache(requestOrOrigin, ctx);
  }

  const summary = await env.DB.prepare(
    `SELECT COUNT(*) AS visible_count, MAX(updated_at) AS latest_updated_at
     FROM sponsors
     WHERE hidden = 0 AND amount > 0`,
  ).first();

  return {
    ok: true,
    pulled: pulledRes.items.length,
    pagesFetched: pulledRes.pagesFetched,
    skipped: pulledRes.skipped,
    upserted,
    unchanged,
    migratedPlaceholders,
    totalVisible: Number(summary?.visible_count ?? 0),
    updatedAt: summary?.latest_updated_at ?? null,
  };
}

async function constantTimeSecretEquals(provided, expected) {
  const [aHex, bHex] = await Promise.all([sha256Hex(provided), sha256Hex(expected)]);
  return timingSafeEqualBytes(encoder.encode(aHex), encoder.encode(bHex));
}

function webhookJson(body, status = 200) {
  return Response.json(body, { status, headers: { ...PRIVATE_NO_STORE } });
}

function adminJson(body, status = 200) {
  return Response.json(body, { status, headers: { ...CORS, ...PRIVATE_NO_STORE } });
}

/**
 * 爱发电官方 Webhook 回调接口：POST /v1/webhooks/afdian（兼支持 /api/v1/webhooks/afdian）
 * - 强制要求配置 AFDIAN_WEBHOOK_SECRET 并通过 query `?secret=...` 常量时间比对；
 * - 绝不信任入站 body 中的金额，也绝不持久化任何订单号/收货信息/原始 user_id；
 * - 合规秒回 `{"ec":200,"em":""}`，并在 `ctx.waitUntil` 中反查爱发电 Open API 更新 D1。
 */
export async function handleAfdianWebhook(request, url, env, ctx) {
  const expectedSecret = String(env?.AFDIAN_WEBHOOK_SECRET ?? '').trim();
  if (!expectedSecret) {
    return webhookJson({ ec: 503, em: 'webhook_unconfigured' }, 503);
  }

  const providedSecret = url.searchParams.get('secret') ?? '';
  if (!providedSecret || !(await constantTimeSecretEquals(providedSecret, expectedSecret))) {
    return webhookJson({ ec: 403, em: 'forbidden' }, 403);
  }

  const contentLength = Number(request.headers.get('Content-Length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BODY_BYTES) {
    return webhookJson({ ec: 413, em: 'payload_too_large' }, 413);
  }

  const rawBody = await request.text();
  if (encoder.encode(rawBody).byteLength > MAX_WEBHOOK_BODY_BYTES) {
    return webhookJson({ ec: 413, em: 'payload_too_large' }, 413);
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return webhookJson({ ec: 400, em: 'invalid_json' }, 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return webhookJson({ ec: 400, em: 'invalid_payload' }, 400);
  }

  const cooldownMs = Math.max(0, Number(env?.AFDIAN_WEBHOOK_COOLDOWN_MS ?? DEFAULT_WEBHOOK_COOLDOWN_MS) || 0);
  const now = Date.now();
  const hasCreds = Boolean(String(env?.AFDIAN_USER_ID ?? '').trim() && String(env?.AFDIAN_TOKEN ?? '').trim());

  if (hasCreds && !activeWebhookSyncPromise && (cooldownMs === 0 || now - lastWebhookSyncAtMs >= cooldownMs)) {
    lastWebhookSyncAtMs = now;
    const syncJob = syncAfdianSponsorsFromOpenApi(env, request, ctx)
      .catch(err => {
        console.error('[afdian-webhook] background sync failed:', err?.message ?? err);
      })
      .finally(() => {
        activeWebhookSyncPromise = null;
      });
    activeWebhookSyncPromise = syncJob;
    if (ctx?.waitUntil) {
      ctx.waitUntil(syncJob);
    }
  }

  return webhookJson({ ec: 200, em: '' }, 200);
}

/**
 * 管理员云端一键拉取接口：POST /v1/admin/sponsors/pull-afdian
 */
export async function handleAdminPullAfdianSponsors(request, env, ctx) {
  const userId = String(env?.AFDIAN_USER_ID ?? '').trim();
  const token = String(env?.AFDIAN_TOKEN ?? '').trim();
  if (!userId || !token) {
    return adminJson(
      { ok: false, error: 'afdian_unconfigured', message: '未配置 AFDIAN_USER_ID 或 AFDIAN_TOKEN' },
      503,
    );
  }

  try {
    const result = await syncAfdianSponsorsFromOpenApi(env, request, ctx);
    return adminJson({
      ok: true,
      pulled: result.pulled,
      pagesFetched: result.pagesFetched,
      skipped: result.skipped,
      upserted: result.upserted,
      unchanged: result.unchanged,
      migratedPlaceholders: result.migratedPlaceholders,
      totalVisible: result.totalVisible,
      updatedAt: result.updatedAt,
    }, 200);
  } catch (err) {
    console.error('[admin-pull-afdian] failed:', err?.message ?? err);
    return adminJson(
      { ok: false, error: 'afdian_upstream_failed', message: String(err?.message ?? '爱发电 Open API 拉取失败') },
      502,
    );
  }
}
