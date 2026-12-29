// 青逝痕 Tenkinoko 制作
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: yieldToMain } = require('node:timers/promises');
const { flushReportsForExit } = require('./startup-guard.cjs');

const MAX_STORED_REPORTS = 100;
const CAREER_LEDGER_FILENAME = 'career-ledger.json';
const MAX_CAREER_LEDGER_BYTES = 16 * 1024 * 1024;
const MAX_CAREER_ENTRIES = 10000;
const MAX_CAREER_ENTRY_BYTES = 16 * 1024;
const MAX_RECORD_BYTES = 8 * 1024 * 1024;
const INDEX_FILENAME = '.prts-report-index.json';
const PENDING_FILENAME = '.prts-pending-live.json';
const EVICTED = Symbol('evicted');
const verifiedEntries = new WeakSet();
const SAFE_FILE_RE = /^report-[A-Za-z0-9._-]{1,88}\.json$/;

function sanitizePart(raw, fallback = 'local') {
  const cleaned = String(raw ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return cleaned || fallback;
}

function storageIdFromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const seenAt = Number(record.seenAt);
  if (!Number.isFinite(seenAt) || seenAt <= 0) return null;
  const matchRaw = record.report?.match;
  const matchPart = matchRaw === null || matchRaw === undefined ? 'local' : sanitizePart(matchRaw, 'local');
  return `report-${Math.trunc(seenAt)}-${matchPart}`;
}

function filenameFromStorageId(storageId) {
  const base = String(storageId ?? '').replace(/^saved:/, '');
  const candidate = base.endsWith('.json') ? base : `${base}.json`;
  if (!SAFE_FILE_RE.test(candidate) || candidate.includes('..')) return null;
  return candidate;
}

function resolveDefaultReportDir(app, product) {
  const folderName = (product?.desktop?.productName || 'PRTS Stronghold').replace(/[<>:"/\\|?*]/g, '').trim() || 'PRTS Stronghold';
  try {
    const docs = app.getPath('documents');
    if (docs) return path.join(docs, folderName, 'BattleReports');
  } catch {}
  return path.join(app.getPath('userData'), 'battle-reports');
}

function atomicReplace(filePath, write) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    write(tmpPath);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

function atomicWriteJson(filePath, data) {
  atomicReplace(filePath, tmp => fs.writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data), { flush: true }));
}

async function atomicReplaceAsync(filePath, write, mutation) {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await write(tmpPath);
    // 退出时已同步提交了更新的快照，不能再用旧临时文件覆盖它。
    if (mutation?.result) return fs.promises.rm(tmpPath, { force: true });
    if (mutation) mutation.renaming = tmpPath;
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    // flushSync 已成功撤销这一次 rename 的唯一源文件。
    if (mutation?.result && mutation.renaming === tmpPath && err.code === 'ENOENT') return;
    try { await fs.promises.rm(tmpPath, { force: true }); } catch {}
    throw err;
  } finally {
    if (mutation) mutation.renaming = null;
  }
}

function atomicWriteJsonAsync(filePath, data, mutation) {
  const content = typeof data === 'string' ? data : JSON.stringify(data);
  return atomicReplaceAsync(filePath, tmp => fs.promises.writeFile(tmp, content, { flush: true }), mutation);
}

function verifyWritableDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  const probe = path.join(dirPath, `.prts-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(probe, 'ok', 'utf8');
  fs.rmSync(probe, { force: true });
}

async function verifyWritableDirAsync(dirPath) {
  await fs.promises.mkdir(dirPath, { recursive: true });
  const probe = path.join(dirPath, `.prts-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.promises.writeFile(probe, 'ok', 'utf8');
  await fs.promises.rm(probe, { force: true });
}

function blockedCareerKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

// 仅处理刚从磁盘解析的 JSON。按最坏转义长度估算，接近上限才需要精确序列化。
function cleanCareerFields(value) {
  if (typeof value === 'string') return 2 + 6 * value.length;
  if (value === null || typeof value !== 'object') return 25;
  let bytes = 2;
  const array = Array.isArray(value);
  for (const key of Object.keys(value)) {
    if (blockedCareerKey(key)) {
      delete value[key];
      continue;
    }
    bytes += (array ? 1 : 4 + 6 * key.length) + cleanCareerFields(value[key]);
  }
  return bytes;
}

function sanitizeCareerEntry(value, fromDisk = false) {
  if (!value || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return null;
  if (typeof value.matchKey !== 'string' || !value.matchKey.trim() || value.matchKey.length > 160) return null;
  if (value.endedAt !== undefined && !Number.isFinite(value.endedAt)) return null;
  try {
    if (fromDisk) {
      value.endedAt ??= Date.now();
      if (cleanCareerFields(value) > MAX_CAREER_ENTRY_BYTES &&
        Buffer.byteLength(JSON.stringify(value)) > MAX_CAREER_ENTRY_BYTES) return null;
      return value;
    }
    const serialized = JSON.stringify({ ...value, endedAt: value.endedAt ?? Date.now() }, (key, item) =>
      blockedCareerKey(key) ? undefined : item);
    if (Buffer.byteLength(serialized) > MAX_CAREER_ENTRY_BYTES) return null;
    return JSON.parse(serialized);
  } catch {
    return null;
  }
}

function parseCareerLedger(raw) {
  try {
    const data = JSON.parse(raw);
    if (data?.schemaVersion === 1 && Array.isArray(data.entries)) {
      return data.entries.slice(0, MAX_CAREER_ENTRIES).map(entry => sanitizeCareerEntry(entry, true)).filter(Boolean);
    }
  } catch {}
  return [];
}

function readCareerLedger(dir) {
  const file = path.join(dir, CAREER_LEDGER_FILENAME);
  try {
    if (fs.statSync(file).size > MAX_CAREER_LEDGER_BYTES) return [];
    return parseCareerLedger(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function readCareerLedgerAsync(dir) {
  const file = path.join(dir, CAREER_LEDGER_FILENAME);
  try {
    if ((await fs.promises.stat(file)).size > MAX_CAREER_LEDGER_BYTES) return [];
    return parseCareerLedger(await fs.promises.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function buildCareerLedger(existing, incoming) {
  const byKey = new Map(existing.map(entry => [entry.matchKey, entry]));
  for (const value of incoming) {
    const entry = sanitizeCareerEntry(value);
    if (entry) byKey.set(entry.matchKey, entry);
  }
  const ledger = { schemaVersion: 1, updatedAt: Date.now(), entries: [] };
  let bytes = Buffer.byteLength(JSON.stringify(ledger));
  for (const entry of [...byKey.values()].sort((a, b) => b.endedAt - a.endedAt)) {
    bytes += Buffer.byteLength(JSON.stringify(entry)) + (ledger.entries.length ? 1 : 0);
    if (bytes > MAX_CAREER_LEDGER_BYTES || ledger.entries.length >= MAX_CAREER_ENTRIES) break;
    ledger.entries.push(entry);
  }
  return ledger;
}

function decodeStoredRecord(rawText) {
  let parsed;
  try { parsed = JSON.parse(rawText); } catch { return null; }
  const record = parsed?.record ?? parsed;
  if (!record?.report || typeof record.report !== 'object') return null;
  const seenAt = Number(record.seenAt);
  if (!Number.isFinite(seenAt) || seenAt <= 0) return null;
  return { record, seenAt, savedAt: parsed.savedAt };
}

function parseIndex(raw) {
  const { schemaVersion, entries } = JSON.parse(raw);
  if (schemaVersion !== 1 || !Array.isArray(entries)) return new Map();
  return new Map(entries.map(entry => [entry.storageId, entry]));
}

function indexEntry(storageId, seenAt, { size, mtimeMs }) {
  return { storageId, seenAt: Math.trunc(seenAt), size, mtimeMs };
}

function matchingEntry(index, storageId, stat) {
  const entry = index.get(storageId);
  if (entry && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs &&
    Number.isInteger(entry.seenAt) && entry.seenAt > 0) {
    return verifiedEntries.has(entry) ? entry : indexEntry(storageId, entry.seenAt, stat);
  }
}

function scanEntry(storageId, stat, raw) {
  const payload = decodeStoredRecord(raw);
  if (!payload) return null;
  const entry = indexEntry(storageId, payload.seenAt, stat);
  verifiedEntries.add(entry);
  return entry;
}

function readableSize({ size }) {
  return size > 0 && size <= MAX_RECORD_BYTES;
}

async function readReportText(dir, { storageId }) {
  const file = path.join(dir, `${storageId}.json`);
  try {
    if (!readableSize(await fs.promises.stat(file))) return null;
    const rawJson = await fs.promises.readFile(file, 'utf8');
    return { storageId, rawJson };
  } catch {
    // 索引发布后，文件仍可能被移走或变得不可读。
    return null;
  }
}

function parseStoredRecordPayload(file, rawText) {
  const payload = decodeStoredRecord(rawText);
  if (!payload) return null;
  const { record: rec, seenAt } = payload;
  const storageId = file.replace(/\.json$/, '');
  return {
    key: `saved:${storageId}`,
    storageId,
    label: typeof rec.label === 'string' && rec.label.trim() ? rec.label : '本地战报',
    seenAt: Math.trunc(seenAt),
    report: rec.report,
    ...(rec.manualNames && typeof rec.manualNames === 'object' ? { manualNames: rec.manualNames } : {}),
    ...(typeof rec.manualSelfSeat === 'number' ? { manualSelfSeat: rec.manualSelfSeat } : {}),
  };
}

function reportProgress(report) {
  const rounds = Array.isArray(report.rounds) ? report.rounds : [];
  const last = rounds.at(-1);
  return {
    round: Math.max(report.current ?? 0, last?.number ?? 0),
    ended: report.livePhase === 'end' || last?.phase === 'end',
    count: rounds.length,
  };
}

// 复制会刷新 mtime，手工改名会刷新 savedAt；同局先保留更完整的战斗进度。
function newerDestination(sourceText, destinationText) {
  const source = decodeStoredRecord(sourceText);
  const destination = decodeStoredRecord(destinationText);
  if (!source || !destination) return !source;
  const from = reportProgress(source.record.report);
  const to = reportProgress(destination.record.report);
  if (to.round !== from.round) return to.round > from.round;
  if (to.ended !== from.ended) return to.ended;
  if (to.count !== from.count) return to.count > from.count;
  return (destination.savedAt ?? 0) > (source.savedAt ?? 0);
}

async function newerDestinationAsync(sourceText, dst) {
  return (await fs.promises.stat(dst)).size <= MAX_RECORD_BYTES &&
    newerDestination(sourceText, await fs.promises.readFile(dst, 'utf8'));
}

function createReportStore({ userDataDir, defaultDir, maxReports = MAX_STORED_REPORTS, asyncIo = false }) {
  const configFile = path.join(userDataDir, 'report-storage.json');
  const pendingFile = path.join(userDataDir, PENDING_FILENAME);
  const resolvedDefaultDir = path.resolve(defaultDir);

  let customDirLoaded = false;
  let cachedCustomDir = null;
  let reportIndex = null;
  let indexedDir = '';
  let warmup = null;

  // 写入和它触发的淘汰必须有同一个提交顺序，不能按文件各自排队。
  const pending = new Set();
  const failures = new Map();
  let reportTail = Promise.resolve();
  let queuedWrite = null;
  let switchingTo = null;
  let activeMigrationTracker = null;
  let migrationChain = Promise.resolve();
  let directoryTasks = 0;

  function runSerializedMigration(task) {
    directoryTasks++;
    const next = migrationChain.catch(() => {}).then(task).finally(() => { directoryTasks--; });
    migrationChain = next;
    return next;
  }

  function runReportTask(task) {
    queuedWrite = null;
    const next = reportTail.then(task);
    // 后续读写只等待完成顺序。战报失败由 finish 按局保留到重试或明确删除。
    reportTail = next.catch(() => {});
    return next;
  }

  function finish(op, result) {
    pending.delete(op);
    if (!result.ok) failures.set(op.filename, result);
    else if (op.clear) failures.clear();
    else failures.delete(op.filename);
    return result;
  }

  async function flush() {
    let tail;
    do {
      tail = reportTail;
      await tail;
    } while (tail !== reportTail);
    return failures.size === 0;
  }

  function flushSync() {
    queuedWrite = null;
    try {
      // 目标目录已完成回放，只有配置替换尚在途。退出时先确定重开会读的目录。
      if (pending.size && switchingTo) {
        writeCustomDir(switchingTo === resolvedDefaultDir ? null : switchingTo);
        invalidateCache();
      }
      for (const op of pending) {
        // 撤销失败时保留原串行队列，绝不能抢先确认排在旧 rename 后的新版。
        if (op.renaming) fs.rmSync(op.renaming, { force: true });
        op.result = finish(op, commitSync(op));
      }
      if (warmup?.wrote) ensureCacheSync(activeDir());
      return failures.values().next().value ?? { ok: true };
    } catch (err) {
      // 同步切库或撤销 rename 失败时，原队列仍能完成，不能提前结算尾帧。
      return ioFailure(err);
    }
  }

  function readCustomDir() {
    if (customDirLoaded) return cachedCustomDir;
    customDirLoaded = true;
    try {
      if (!fs.existsSync(configFile)) {
        cachedCustomDir = null;
        return null;
      }
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      if (parsed && typeof parsed.customDir === 'string' && parsed.customDir.trim()) {
        cachedCustomDir = path.resolve(parsed.customDir.trim());
        return cachedCustomDir;
      }
    } catch {}
    cachedCustomDir = null;
    return null;
  }

  function writeCustomDir(customDir) {
    const resolved = customDir ? path.resolve(customDir) : null;
    atomicWriteJson(configFile, {
      schemaVersion: 1,
      customDir: resolved,
      updatedAt: new Date().toISOString(),
    });
    customDirLoaded = true;
    cachedCustomDir = resolved;
  }

  function activeDir() {
    const custom = readCustomDir();
    return custom || resolvedDefaultDir;
  }

  async function readCustomDirAsync() {
    if (customDirLoaded) return cachedCustomDir;
    let custom;
    try {
      custom = JSON.parse(await fs.promises.readFile(configFile, 'utf8'))?.customDir;
    } catch {}
    // 冷启时其他调用可能已先读完配置，甚至已经切换目录。
    if (!customDirLoaded) {
      customDirLoaded = true;
      if (typeof custom === 'string' && custom.trim()) cachedCustomDir = path.resolve(custom.trim());
    }
    return cachedCustomDir;
  }

  async function activeDirAsync() {
    const custom = await readCustomDirAsync();
    return custom || resolvedDefaultDir;
  }

  async function writeCustomDirAsync(customDir) {
    const resolved = customDir ? path.resolve(customDir) : null;
    switchingTo = resolved || resolvedDefaultDir;
    try {
      await atomicWriteJsonAsync(configFile, {
        schemaVersion: 1,
        customDir: resolved,
        updatedAt: new Date().toISOString(),
      });
      customDirLoaded = true;
      cachedCustomDir = resolved;
    } finally {
      switchingTo = null;
    }
  }

  function isReportFile(entry) {
    return entry.isFile() && entry.name !== 'report-storage.json' && SAFE_FILE_RE.test(entry.name);
  }

  function listReportFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.filter(isReportFile).map(entry => entry.name);
  }

  async function listReportFilesAsync(dir) {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    return entries.filter(isReportFile).map(entry => entry.name);
  }

  function buildConfig(dir, count) {
    const custom = readCustomDir();
    return {
      dir,
      defaultDir: resolvedDefaultDir,
      isCustom: Boolean(custom && path.resolve(custom).toLowerCase() !== resolvedDefaultDir.toLowerCase()),
      count: Math.min(count, maxReports),
      maxCount: maxReports,
    };
  }

  function getConfig() {
    const dir = activeDir();
    if (indexedDir === dir) return buildConfig(dir, reportIndex.length);
    let count = 0;
    try {
      count = listReportFiles(dir).length;
    } catch {}
    return buildConfig(dir, count);
  }

  async function getConfigAsync() {
    const dir = await activeDirAsync();
    if (indexedDir === dir) return buildConfig(dir, reportIndex.length);
    let count = 0;
    try {
      count = (await listReportFilesAsync(dir)).length;
    } catch {}
    return buildConfig(dir, count);
  }

  function invalidateCache() {
    reportIndex = null;
    indexedDir = '';
    warmup = null;
  }

  // 索引只是可重建的加速文件，不参与战报提交或退出刷盘的成功判定。
  async function refreshIndex(dir) {
    if (indexedDir !== dir) return;
    try {
      const data = JSON.stringify({ schemaVersion: 1, entries: reportIndex });
      await atomicReplaceAsync(path.join(dir, INDEX_FILENAME), tmp => fs.promises.writeFile(tmp, data));
    } catch {}
  }

  function refreshIndexSync(dir) {
    if (indexedDir !== dir) return;
    try {
      atomicReplace(path.join(dir, INDEX_FILENAME), tmp =>
        fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, entries: reportIndex })));
    } catch {}
  }

  function readIndexSync(dir) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    let prior = new Map();
    try { prior = parseIndex(fs.readFileSync(path.join(dir, INDEX_FILENAME), 'utf8')); } catch {}
    return scanFilesSync(dir, listReportFiles(dir), prior);
  }

  function scanFilesSync(dir, files, prior) {
    const entries = [];
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const id = file.slice(0, -5);
      try {
        const stat = fs.statSync(fullPath);
        if (!readableSize(stat)) continue;
        const entry = matchingEntry(prior, id, stat) ?? scanEntry(id, stat, fs.readFileSync(fullPath, 'utf8'));
        if (entry) entries.push(entry);
      } catch {
        // 单个文件损坏或刚被删除，不影响其余战报。
      }
    }
    return entries.sort((a, b) => b.seenAt - a.seenAt);
  }

  async function scanFiles(dir, prior, generation) {
    const files = await listReportFilesAsync(dir);
    const byId = new Map();
    let changed = false;
    async function readEntry(file) {
      const fullPath = path.join(dir, file);
      const id = file.slice(0, -5);
      try {
        const stat = await fs.promises.stat(fullPath);
        if (!readableSize(stat)) return;
        const hit = matchingEntry(prior, id, stat);
        if (hit) return hit;
        const entry = scanEntry(id, stat, await fs.promises.readFile(fullPath, 'utf8'));
        if (entry) changed = true;
        return entry;
      } catch {
        // 单个文件损坏或刚被删除，不影响其余战报。
      }
    }
    // 有界并发覆盖磁盘等待，按目录原顺序合入，保持同时间条目的排序稳定。
    for (let i = 0; i < files.length; i += 6) {
      if (i) await yieldToMain();
      if (generation && generation !== warmup) return;
      const entries = await Promise.all(files.slice(i, i + 6).map(readEntry));
      for (const entry of entries) if (entry) byId.set(entry.storageId, entry);
    }
    return { byId, changed };
  }

  async function readHistory(dir, generation, inQueue) {
    let prior = new Map();
    try { prior = parseIndex(await fs.promises.readFile(path.join(dir, INDEX_FILENAME), 'utf8')); } catch {}
    const scan = await scanFiles(dir, prior, generation);
    if (!scan) return;
    const { byId, changed } = scan;
    async function publish() {
      if (generation !== warmup) return;
      // 本轮扫描开始后已提交的最后一次变更优先。null 是删除墓碑，不能随写队列出队。
      for (const [id, entry] of generation.changes) {
        if (entry) byId.set(id, entry);
        else byId.delete(id);
      }
      reportIndex = [...byId.values()].sort((a, b) => b.seenAt - a.seenAt);
      indexedDir = dir;
      warmup = null;
      if (generation.wrote) await trimCommitted(dir);
      if (!inQueue && (changed || prior.size !== byId.size || generation.changes.size)) await refreshIndex(dir);
    }
    return inQueue ? publish() : runReportTask(publish);
  }

  function startWarmup(dir, inQueue = false) {
    const generation = { changes: new Map(), wrote: false };
    warmup = generation;
    generation.ready = readHistory(dir, generation, inQueue).finally(() => {
      if (warmup === generation) warmup = null;
    });
    return generation.ready;
  }

  async function warmCacheAsync() {
    const dir = await activeDirAsync();
    if (indexedDir !== dir) {
      await (warmup ? warmup.ready : startWarmup(dir));
      if (indexedDir !== activeDir()) return warmCacheAsync();
    }
    return reportIndex.slice(0, maxReports);
  }

  function ensureCacheSync(dir) {
    if (indexedDir === dir) return reportIndex;
    const needsTrim = warmup?.wrote;
    warmup = null;
    reportIndex = readIndexSync(dir);
    indexedDir = dir;
    if (needsTrim) trimCommittedSync(dir);
    if (reportIndex.length || needsTrim) refreshIndexSync(dir);
    return reportIndex;
  }

  function loadRecords({ omitRecords = false } = {}) {
    flushSync();
    const dir = activeDir();
    const index = ensureCacheSync(dir).slice(0, maxReports);
    const config = buildConfig(dir, index.length);
    if (omitRecords) return { config };
    const records = [];
    for (const { storageId } of index) {
      const file = `${storageId}.json`;
      const fullPath = path.join(dir, file);
      try {
        if (!readableSize(fs.statSync(fullPath))) continue;
        const record = parseStoredRecordPayload(file, fs.readFileSync(fullPath, 'utf8'));
        if (record) records.push(record);
      } catch {}
    }
    return { config, records };
  }

  async function loadRecordsAsync({ omitRecords = false } = {}) {
    await reportTail;
    const index = await warmCacheAsync();
    const dir = indexedDir;
    const config = buildConfig(dir, index.length);
    if (omitRecords) return { config };
    const records = [];
    for (let i = 0; i < index.length; i++) {
      if (i && i % 6 === 0) await yieldToMain();
      const item = await readReportText(dir, index[i]);
      if (!item) continue;
      const record = parseStoredRecordPayload(`${item.storageId}.json`, item.rawJson);
      if (record) records.push(record);
    }
    return { config, records };
  }

  async function loadTextBatchAsync({ offset = 0, limit = 8 } = {}) {
    offset = Math.max(0, Math.trunc(Number(offset) || 0));
    limit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 8)));
    await reportTail;
    const index = await warmCacheAsync();
    const dir = indexedDir;
    const total = index.length;
    const config = buildConfig(dir, total);
    const page = index.slice(offset, offset + limit);
    const items = await Promise.all(page.map(entry => readReportText(dir, entry)));
    return { config, total, nextOffset: offset + page.length, items: items.filter(Boolean) };
  }

  function committed(filename, entry = null, serialized = null) {
    const id = filename.slice(0, -5);
    if (entry) verifiedEntries.add(entry);
    if (warmup) {
      warmup.changes.set(id, entry);
      if (entry) warmup.wrote = true;
    }
    if (reportIndex) {
      reportIndex = reportIndex.filter(item => item.storageId !== id);
      if (entry) {
        reportIndex.push(entry);
        reportIndex.sort((a, b) => b.seenAt - a.seenAt);
      }
    }
    if (activeMigrationTracker) {
      activeMigrationTracker.delete(filename);
      activeMigrationTracker.set(filename, serialized);
    }
  }

  function detachFile(dir, file, reason) {
    // 移走正式路径和发布删除不能被退出接管打断。异步清理只持有唯一墓碑。
    const tombstone = path.join(dir, `.prts-${crypto.randomUUID()}.deleted`);
    try {
      fs.renameSync(path.join(dir, file), tombstone);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      committed(file, null, reason);
      return null;
    }
    committed(file, null, reason);
    return tombstone;
  }

  async function removeFiles(dir, files, op, reason) {
    for (const file of files) {
      if (op?.result) return;
      const tombstone = detachFile(dir, file, reason);
      if (tombstone) await fs.promises.rm(tombstone, { force: true });
    }
  }

  function removeFilesSync(dir, files, reason) {
    for (const file of files) {
      const tombstone = detachFile(dir, file, reason);
      if (tombstone) fs.rmSync(tombstone, { force: true });
    }
  }

  function excessFiles(index) {
    return index.slice(maxReports).map(item => `${item.storageId}.json`);
  }

  // 磁盘索引的时间可能被抬高或压低。仅在永久淘汰前按 size/mtime 复用已读正文或刚提交的时间。
  function verifiedIndex() {
    return new Map(reportIndex.filter(entry => verifiedEntries.has(entry)).map(entry => [entry.storageId, entry]));
  }

  function trimCommittedSync(dir) {
    if (reportIndex.length <= maxReports) return;
    reportIndex = scanFilesSync(dir, listReportFiles(dir), verifiedIndex());
    removeFilesSync(dir, excessFiles(reportIndex), EVICTED);
  }

  async function trimCommitted(dir, op) {
    if (!reportIndex || reportIndex.length <= maxReports) return;
    const index = reportIndex;
    const { byId } = await scanFiles(dir, verifiedIndex());
    if (index !== reportIndex) return;
    reportIndex = [...byId.values()].sort((a, b) => b.seenAt - a.seenAt);
    await removeFiles(dir, excessFiles(reportIndex), op, EVICTED);
  }

  function success(op, config) {
    return op.record ? { ok: true, storageId: op.record.storageId, config } : { ok: true, config };
  }

  function ioFailure(err) {
    return { ok: false, error: err.code || 'report_io_failed' };
  }

  function commitSync(op) {
    if (op.rejected) return op.rejected;
    try {
      if (op.filename === PENDING_FILENAME) {
        if (op.serialized) atomicWriteJson(pendingFile, op.serialized);
        else fs.rmSync(pendingFile, { force: true });
        return { ok: true };
      }
      const dir = activeDir();
      ensureCacheSync(dir);
      if (op.record) {
        const file = path.join(dir, op.filename);
        atomicWriteJson(file, op.serialized);
        try { op.record.mtimeMs = fs.statSync(file).mtimeMs; } catch {}
        committed(op.filename, op.record, op.serialized);
        trimCommittedSync(dir);
      } else {
        removeFilesSync(dir, op.clear ? listReportFiles(dir) : [op.filename]);
      }
      refreshIndexSync(dir);
      return success(op, getConfig());
    } catch (err) {
      return ioFailure(err);
    }
  }

  async function commitAsync(op) {
    if (op.rejected) return op.rejected;
    try {
      if (op.filename === PENDING_FILENAME) {
        if (op.serialized) await atomicWriteJsonAsync(pendingFile, op.serialized, op);
        else await fs.promises.rm(pendingFile, { force: true });
        return { ok: true };
      }
      const dir = await activeDirAsync();
      // 未启动预热的首次写入本身已持有队列，直接完成扫描，不能再次排队等待自己。
      if (!reportIndex && !warmup) await startWarmup(dir, true);
      if (op.result) return op.result;
      if (op.record) {
        const file = path.join(dir, op.filename);
        await atomicWriteJsonAsync(file, op.serialized, op);
        if (op.result) return op.result;
        try { op.record.mtimeMs = (await fs.promises.stat(file)).mtimeMs; } catch {}
        if (op.result) return op.result;
        committed(op.filename, op.record, op.serialized);
        await trimCommitted(dir, op);
      } else {
        await removeFiles(dir, op.clear ? await listReportFilesAsync(dir) : [op.filename], op);
      }
      if (op.result) return op.result;
      await refreshIndex(dir);
      const config = await getConfigAsync();
      return op.result ?? success(op, config);
    } catch (err) {
      return ioFailure(err);
    }
  }

  function mutate(op) {
    if (!asyncIo) return finish(op, commitSync(op));
    // 仅合并还未开始的连续同局快照，期间有删除或切目录就必须另排。
    if (op.record && queuedWrite?.filename === op.filename) {
      queuedWrite.record = op.record;
      queuedWrite.serialized = op.serialized;
      return queuedWrite.done;
    }
    pending.add(op);
    op.done = runReportTask(async () => {
      if (queuedWrite === op) queuedWrite = null;
      const result = await commitAsync(op);
      return op.result ? result : finish(op, result);
    });
    if (op.record) queuedWrite = op;
    return op.done;
  }

  // 暂存只共享串行写入与退出刷盘，永不进入正式目录、索引、容量和迁移。
  async function loadPending() {
    await reportTail;
    const item = await readReportText(userDataDir, { storageId: PENDING_FILENAME.slice(0, -5) });
    const record = item && decodeStoredRecord(item.rawJson)?.record;
    if (!record || !filenameFromStorageId(record.storageId) || record.key !== `saved:${record.storageId}`
        || !Array.isArray(record.report.rounds)) return null;
    return record;
  }

  function savePending(record) {
    return record === null ? mutate({ filename: PENDING_FILENAME }) : saveRecord(record, true);
  }

  function saveRecord(record, provisional = false) {
    if (!record || typeof record !== 'object' || !record.report || typeof record.report !== 'object') {
      return { ok: false, error: 'invalid_record' };
    }
    if (typeof record.key === 'string' && record.key.startsWith('demo:')) {
      return { ok: false, error: 'demo_skipped' };
    }
    const rounds = Array.isArray(record.report.rounds) ? record.report.rounds : [];
    const ops = record.report.telemetry?.operators;
    if (rounds.length === 0 && (!Array.isArray(ops) || ops.length === 0)) {
      return { ok: false, error: 'empty_record' };
    }
    const storageId = (typeof record.storageId === 'string' && filenameFromStorageId(record.storageId))
      ? record.storageId.replace(/^saved:/, '').replace(/\.json$/, '')
      : storageIdFromRecord(record);
    const filename = provisional ? PENDING_FILENAME : filenameFromStorageId(storageId);
    const seenAt = Math.trunc(Number(record.seenAt));
    if (!filename || !Number.isFinite(seenAt) || seenAt <= 0) return { ok: false, error: 'invalid_storage_id' };

    const storedRecord = {
      key: `saved:${storageId}`,
      storageId,
      label: typeof record.label === 'string' && record.label.trim() ? record.label : '本地战报',
      seenAt,
      report: record.report,
      ...(record.manualNames && typeof record.manualNames === 'object' ? { manualNames: record.manualNames } : {}),
      ...(typeof record.manualSelfSeat === 'number' ? { manualSelfSeat: record.manualSelfSeat } : {}),
    };
    const payload = {
      schemaVersion: 1,
      savedAt: Date.now(),
      record: storedRecord,
    };
    const serialized = JSON.stringify(payload);
    const size = Buffer.byteLength(serialized, 'utf8');
    if (size > MAX_RECORD_BYTES) {
      // 与同局在途的旧快照保持回执顺序，避免旧成功覆盖本次失败。
      return mutate({ filename, rejected: { ok: false, error: 'record_too_large' } });
    }
    if (provisional) return mutate({ filename, serialized });
    return mutate({ filename, record: { storageId, seenAt, size }, serialized });
  }

  function deleteRecord(keyOrId) {
    const filename = filenameFromStorageId(keyOrId);
    if (!filename) return { ok: false, config: getConfig() };
    return mutate({ filename });
  }

  function clearRecords() {
    return mutate({ clear: true });
  }

  function loadCareerLedger() {
    const dir = activeDir();
    return { dir, entries: readCareerLedger(dir) };
  }

  function loadCareerLedgerAsync() {
    return runSerializedMigration(async () => {
      const dir = await activeDirAsync();
      return { dir, entries: await readCareerLedgerAsync(dir) };
    });
  }

  function upsertCareerEntries(entries, dir = activeDir()) {
    if (!Array.isArray(entries)) return { ok: false, count: 0, dir };
    const ledger = buildCareerLedger(readCareerLedger(dir), entries);
    atomicWriteJson(path.join(dir, CAREER_LEDGER_FILENAME), ledger);
    return { ok: true, count: ledger.entries.length, dir };
  }

  async function writeCareerEntriesAsync(dir, entries) {
    if (!Array.isArray(entries)) return { ok: false, count: 0, dir };
    const ledger = buildCareerLedger(await readCareerLedgerAsync(dir), entries);
    await atomicWriteJsonAsync(path.join(dir, CAREER_LEDGER_FILENAME), ledger);
    return { ok: true, count: ledger.entries.length, dir };
  }

  function upsertCareerEntriesAsync(entries) {
    return runSerializedMigration(async () => writeCareerEntriesAsync(await activeDirAsync(), entries));
  }

  function clearCareerLedger() {
    const dir = activeDir();
    fs.rmSync(path.join(dir, CAREER_LEDGER_FILENAME), { force: true });
    return { ok: true, dir };
  }

  function clearCareerLedgerAsync() {
    return runSerializedMigration(async () => {
      const dir = await activeDirAsync();
      await fs.promises.rm(path.join(dir, CAREER_LEDGER_FILENAME), { force: true });
      return { ok: true, dir };
    });
  }

  function requireSaved(result = failures.values().next().value) {
    if (result && !result.ok) throw Object.assign(new Error(`战报保存失败，未切换目录：${result.error}`), { code: result.error });
  }

  function setCustomDirectory(nextDir, { migrate = true, omitRecords = false } = {}) {
    if (typeof nextDir !== 'string' || !nextDir.trim()) {
      throw new Error('请选择有效的保存目录');
    }
    requireSaved(flushSync());
    const prevDir = activeDir();
    const resolvedNext = path.resolve(nextDir.trim());
    verifyWritableDir(resolvedNext);

    let migratedCount = 0;
    if (migrate && prevDir.toLowerCase() !== resolvedNext.toLowerCase() && fs.existsSync(prevDir)) {
      if (fs.existsSync(path.join(prevDir, CAREER_LEDGER_FILENAME))) {
        upsertCareerEntries(readCareerLedger(prevDir), resolvedNext);
      }
      for (const file of listReportFiles(prevDir)) {
        const src = path.join(prevDir, file);
        const dst = path.join(resolvedNext, file);
        const { size } = fs.statSync(src);
        if (size <= 0 || size > MAX_RECORD_BYTES) continue;
        if (fs.existsSync(dst) && fs.statSync(dst).size <= MAX_RECORD_BYTES &&
          newerDestination(fs.readFileSync(src, 'utf8'), fs.readFileSync(dst, 'utf8'))) continue;
        atomicReplace(dst, tmp => fs.copyFileSync(src, tmp));
        migratedCount += 1;
      }
    }
    const isDefault = resolvedNext.toLowerCase() === resolvedDefaultDir.toLowerCase();
    writeCustomDir(isDefault ? null : resolvedNext);
    invalidateCache();
    const loaded = loadRecords({ omitRecords });
    return { ...loaded, migratedCount };
  }

  function resetDirectory(options) {
    requireSaved(flushSync());
    writeCustomDir(null);
    invalidateCache();
    return loadRecords(options);
  }

  async function setCustomDirectoryAsync(nextDir, { migrate = true, omitRecords = false } = {}) {
    if (typeof nextDir !== 'string' || !nextDir.trim()) {
      throw new Error('请选择有效的保存目录');
    }
    return runSerializedMigration(async () => {
      const prevDir = await activeDirAsync();
      const resolvedNext = path.resolve(nextDir.trim());
      await verifyWritableDirAsync(resolvedNext);

      const tracker = new Map();
      activeMigrationTracker = tracker;
      try {
        if (!await flush()) requireSaved();

        let migratedCount = 0;
        const copiedFiles = new Set();
        if (migrate && prevDir.toLowerCase() !== resolvedNext.toLowerCase()) {
          const sourceLedger = await readCareerLedgerAsync(prevDir);
          if (sourceLedger.length || fs.existsSync(path.join(prevDir, CAREER_LEDGER_FILENAME))) {
            await writeCareerEntriesAsync(resolvedNext, sourceLedger);
          }
          const files = await listReportFilesAsync(prevDir);
          const existing = new Set(await listReportFilesAsync(resolvedNext));
          const CONCURRENCY = 8;
          for (let i = 0; i < files.length; i += CONCURRENCY) {
            const batch = files.slice(i, i + CONCURRENCY);
            // 等整批结束再报错，避免重试时仍有上一批的迟到替换。
            const copied = await Promise.allSettled(batch.map(async (file) => {
              const src = path.join(prevDir, file);
              const dst = path.join(resolvedNext, file);
              const st = await fs.promises.stat(src);
              if (!st.isFile() || st.size <= 0 || st.size > MAX_RECORD_BYTES) return null;
              if (existing.has(file) && await newerDestinationAsync(await fs.promises.readFile(src, 'utf8'), dst)) return null;
              await atomicReplaceAsync(dst, tmp => fs.promises.copyFile(src, tmp));
              return file;
            }));
            for (const [index, result] of copied.entries()) {
              if (result.status === 'rejected') {
                // 只允许本轮已记录的并发删除；其它错误必须阻止切库。
                const change = tracker.get(batch[index]);
                if (result.reason.code === 'ENOENT' && (change === null || change === EVICTED)) continue;
                throw result.reason;
              }
              if (result.value) {
                copiedFiles.add(result.value);
                migratedCount += 1;
              }
            }
          }
        }

        // 复制可以并发，回放和切换必须独占提交队列。之后排队的写入直接使用新目录。
        await runReportTask(async () => {
          requireSaved();
          if (tracker.size && prevDir.toLowerCase() !== resolvedNext.toLowerCase()) {
            const existing = new Set(await listReportFilesAsync(resolvedNext));
            for (const [file, serialized] of tracker) {
              if (serialized === EVICTED) continue;
              const dst = path.join(resolvedNext, file);
              if (serialized === null) {
                await fs.promises.rm(dst, { force: true });
                existing.delete(file);
              } else {
                if (existing.has(file) && await newerDestinationAsync(serialized, dst)) continue;
                await atomicWriteJsonAsync(dst, serialized);
                existing.add(file);
                if (!copiedFiles.has(file)) migratedCount += 1;
              }
            }
            // 源库的容量淘汰不是删除指令。目标同局可能更完整，合并完再按目标正文排名。
            if (existing.size > maxReports) {
              const { byId } = await scanFiles(resolvedNext, new Map());
              const ranked = [...byId.values()].sort((a, b) => b.seenAt - a.seenAt);
              for (const file of excessFiles(ranked)) await fs.promises.rm(path.join(resolvedNext, file), { force: true });
            }
          }
          const isDefault = resolvedNext.toLowerCase() === resolvedDefaultDir.toLowerCase();
          await writeCustomDirAsync(isDefault ? null : resolvedNext);
          activeMigrationTracker = null;
          invalidateCache();
        });
        const loaded = await loadRecordsAsync({ omitRecords });
        return { ...loaded, migratedCount };
      } finally {
        if (activeMigrationTracker === tracker) {
          activeMigrationTracker = null;
        }
      }
    });
  }

  async function resetDirectoryAsync(options) {
    return runSerializedMigration(async () => {
      await runReportTask(async () => {
        requireSaved();
        await writeCustomDirAsync(null);
        invalidateCache();
      });
      return loadRecordsAsync(options);
    });
  }

  return {
    loadCareerLedger,
    loadCareerLedgerAsync,
    upsertCareerEntries,
    upsertCareerEntriesAsync,
    clearCareerLedger,
    clearCareerLedgerAsync,
    getConfig,
    getConfigAsync,
    loadRecords,
    loadRecordsAsync,
    loadTextBatchAsync,
    warmCacheAsync,
    loadPending,
    savePending,
    saveRecord,
    deleteRecord,
    clearRecords,
    removeRecord: deleteRecord,
    setCustomDirectory,
    setCustomDirectoryAsync,
    resetDirectory,
    resetDirectoryAsync,
    activeDir,
    hasPendingWrites: () => pending.size > 0,
    hasPendingDirectoryTasks: () => directoryTasks > 0,
    flush,
    flushSync,
  };
}

function installReportStore({ app, ipcMain, dialog, shell, mainWindow, product, defaultDirOverride = null, isTrustedSender = null, asyncIo }) {
  const checkSender = typeof isTrustedSender === 'function' ? isTrustedSender : () => true;
  const useAsyncIo = typeof asyncIo === 'boolean'
    ? asyncIo
    : Boolean(app && typeof app.on === 'function');
  const store = createReportStore({
    userDataDir: app.getPath('userData'),
    defaultDir: defaultDirOverride || resolveDefaultReportDir(app, product),
    asyncIo: useAsyncIo,
  });

  const onBeforeQuit = event => {
    const result = store.flushSync();
    if (!result.ok && store.hasPendingWrites()) {
      // 无法同步接管切库或在途 rename，等原队列完成后再让 Electron 退出。
      event.preventDefault();
      void store.flush().then(() => app.quit());
    }
  };
  // 普通关窗复用既有渲染尾帧 IPC 完成续局认领与落盘；无论成功、失败或超时都放行关闭，绝不锁死窗口。
  let closingWindow = false;
  const onClose = event => {
    const sender = mainWindow.webContents;
    if (!sender || sender.isDestroyed?.() || sender.isCrashed?.() || sender.isLoadingMainFrame?.()) return;
    event.preventDefault();
    if (closingWindow) return;
    closingWindow = true;
    void flushReportsForExit({
      ipcMain,
      sender,
      isTrustedMainSender: isTrustedSender,
      reportStore: store,
      timeoutMs: 5000,
    }).finally(() => {
      closingWindow = false;
      if (mainWindow.isDestroyed()) return;
      mainWindow.removeListener('close', onClose);
      mainWindow.close();
    });
  };
  let warmTimer;
  function cancelWarmup() {
    clearTimeout(warmTimer);
    mainWindow?.removeListener?.('ready-to-show', warm);
  }
  function warm() {
    cancelWarmup();
    void store.warmCacheAsync().catch(() => {});
  }
  if (useAsyncIo) {
    if (mainWindow) {
      if (isTrustedSender && process.platform === 'win32' && typeof ipcMain?.on === 'function') mainWindow.on('close', onClose);
      mainWindow.once?.('ready-to-show', warm);
      warmTimer = setTimeout(warm, 1500).unref();
    } else {
      warm();
    }
    app?.on?.('before-quit', onBeforeQuit);
  }

  const reportStoreChannels = [
    'report-store-career-load',
    'report-store-career-upsert',
    'report-store-career-clear',
    'report-store-load',
    'report-store-load-text-batch',
    'report-store-load-pending',
    'report-store-save-pending',
    'report-store-save',
    'report-store-delete',
    'report-store-reset-dir',
    'report-store-open-dir',
    'report-store-choose-dir',
  ];

  ipcMain.handle('report-store-career-load', (event) => {
    if (!checkSender(event)) return null;
    return useAsyncIo ? store.loadCareerLedgerAsync() : store.loadCareerLedger();
  });
  ipcMain.handle('report-store-career-upsert', (event, entries) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return useAsyncIo ? store.upsertCareerEntriesAsync(entries) : store.upsertCareerEntries(entries);
  });
  ipcMain.handle('report-store-career-clear', (event) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return useAsyncIo ? store.clearCareerLedgerAsync() : store.clearCareerLedger();
  });
  ipcMain.handle('report-store-load', (event) => {
    if (!checkSender(event)) return null;
    return useAsyncIo ? store.loadRecordsAsync() : store.loadRecords();
  });
  ipcMain.handle('report-store-load-text-batch', (event, options) => {
    if (!checkSender(event)) return null;
    return store.loadTextBatchAsync(options);
  });
  ipcMain.handle('report-store-load-pending', event => checkSender(event) ? store.loadPending() : null);
  ipcMain.handle('report-store-save-pending', (event, record) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return store.savePending(record);
  });
  ipcMain.handle('report-store-save', (event, record) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return store.saveRecord(record);
  });
  ipcMain.handle('report-store-delete', (event, keyOrId) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return store.deleteRecord(keyOrId);
  });
  ipcMain.handle('report-store-reset-dir', (event, options) => {
    if (!checkSender(event)) return null;
    if (options?.omitRecords !== true) return useAsyncIo ? store.resetDirectoryAsync() : store.resetDirectory();
    const reset = ({ config }) => ({ canceled: false, migratedCount: 0, config });
    return useAsyncIo ? store.resetDirectoryAsync({ omitRecords: true }).then(reset)
      : reset(store.resetDirectory({ omitRecords: true }));
  });
  ipcMain.handle('report-store-open-dir', async (event) => {
    if (!checkSender(event)) return false;
    const dir = store.activeDir();
    try { await fs.promises.mkdir(dir, { recursive: true }); } catch {}
    const errMsg = await shell.openPath(dir);
    return !errMsg;
  });
  ipcMain.handle('report-store-choose-dir', async (event, options = {}) => {
    if (!checkSender(event)) return { canceled: true, migratedCount: 0 };
    const request = { migrate: options?.migrate !== false, omitRecords: options?.omitRecords === true };
    const currentHistory = () => useAsyncIo ? store.loadRecordsAsync(request) : store.loadRecords(request);
    const current = store.activeDir();
    try { await fs.promises.mkdir(current, { recursive: true }); } catch {}
    const res = await dialog.showOpenDialog(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
      title: '选择本地战报保存目录',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) {
      const loaded = await currentHistory();
      return { canceled: true, ...loaded, migratedCount: 0 };
    }
    try {
      const next = useAsyncIo
        ? await store.setCustomDirectoryAsync(res.filePaths[0], request)
        : store.setCustomDirectory(res.filePaths[0], request);
      return { canceled: false, ...next };
    } catch (err) {
      const loaded = await currentHistory();
      return {
        canceled: false,
        error: err instanceof Error ? err.message : '所选目录不可写入，请更换其他文件夹',
        ...loaded,
        migratedCount: 0,
      };
    }
  });

  return {
    ...store,
    dispose() {
      cancelWarmup();
      mainWindow?.removeListener('close', onClose);
      const result = store.flushSync();
      try { app?.removeListener?.('before-quit', onBeforeQuit); } catch {}
      for (const ch of reportStoreChannels) {
        try { ipcMain?.removeHandler?.(ch); } catch {}
      }
      return result;
    },
  };
}

module.exports = {
  CAREER_LEDGER_FILENAME,
  MAX_CAREER_LEDGER_BYTES,
  MAX_CAREER_ENTRIES,
  MAX_STORED_REPORTS,
  storageIdFromRecord,
  filenameFromStorageId,
  resolveDefaultReportDir,
  createReportStore,
  installReportStore,
};
