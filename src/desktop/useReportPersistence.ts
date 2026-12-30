// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  awaitingReportIdentity,
  hudRecoveryChannel,
  isTerminal,
  MAX_REPORT_HISTORY,
  mergeLoadedHistory,
  mergePreparedHistory,
  prepareHistoryRecord,
  rememberReportNumbers,
  recordStorageId,
  removeHistoryRecord,
  resumePendingRecord,
  type ReportRecord,
  type ReportRecords,
  type ReportSeat,
  type ReportStoreBridge,
  type ReportStoreConfig,
} from './battleReports';

const FALLBACK_STORAGE_KEY = 'prts.savedReports.v1';
const MAX_FALLBACK_RECORDS = 12;

export interface ReportStorageController {
  config: ReportStoreConfig | null;
  nativeSupported: boolean;
  initializing: boolean;
  busy: boolean;
  notice: string;
  error: string;
  chooseDir(): Promise<void>;
  resetDir(): Promise<void>;
  openDir(): Promise<void>;
  deleteRecord(entry: ReportRecord): Promise<void>;
}

function isPersistable(entry: ReportRecord | undefined): entry is ReportRecord {
  if (!entry || entry.key.startsWith('demo:')) return false;
  return (entry.report?.rounds?.length ?? 0) > 0 || (entry.report?.telemetry?.operators?.length ?? 0) > 0
    || Boolean(entry.report?.roundLedger?.rounds.length);
}

function fingerprintRecord(entry: ReportRecord): string {
  const rounds = Array.isArray(entry.report?.rounds) ? entry.report.rounds : [];
  const lastRound = rounds[rounds.length - 1];
  const bossKeys = rounds.reduce(
    (acc, r) => acc + Object.keys(r.bossDamage ?? {}).length + (r.bossOfficial?.length ?? 0) + (r.bossUplinkRows?.length ?? 0),
    0,
  );
  const bossOpSig = rounds.map(r => (r.bossOfficial ?? []).map(h => h.operatorName ?? '').join(',')).join(';');
  const telemetry = entry.report.telemetry;
  const manualNames = entry.manualNames ? JSON.stringify(entry.manualNames) : '';
  return [
    recordStorageId(entry),
    entry.label,
    entry.report.continuity ?? '',
    entry.report.catalogVersion ?? '',
    entry.report.current ?? 0,
    entry.report.livePhase,
    entry.report.self,
    entry.report.self == null ? undefined : entry.report.playerConnStates?.[entry.report.self as ReportSeat],
    JSON.stringify(entry.report.preview),
    JSON.stringify(entry.report.roundLedger),
    rounds.length,
    lastRound?.phase ?? '',
    lastRound?.leaksStatus ?? '',
    lastRound?.assistsStatus ?? '',
    // 同回合的迟到结算、换人及撤下盟约不会改变 phase 或回合数，仍须刷新归档。
    JSON.stringify(rounds.map(r => [r.selfLeaks, r.leaks, r.assists, r.uncoveredLeaks, r.leakMinimums, r.skippedCosts])),
    JSON.stringify(Object.entries(entry.report.lineups ?? {}).map(([id, s]) => [id, s?.shopLevel, s?.activeBonds])),
    JSON.stringify(Object.entries(entry.report.roundLineups ?? {}).map(([n, seats]) =>
      [n, Object.entries(seats ?? {}).map(([id, s]) => [id, s?.activeBonds])])),
    bossKeys,
    bossOpSig,
    telemetry?.peakDps,
    telemetry?.peakDpsSec,
    JSON.stringify(Object.entries(telemetry?.rounds ?? {}).map(([n, r]) => [n, r.peakDps, r.peakDpsSec])),
    Object.keys(entry.report?.eliminated ?? {}).length,
    entry.report.telemetry?.operators?.length ?? 0,
    entry.report.telemetry?.operators?.reduce((sum, op) => sum + (op.totalDamage ?? 0), 0) ?? 0,
    manualNames,
    entry.manualSelfSeat ?? '',
  ].join('|');
}

type DirectoryAction = 'load' | 'choose' | 'reset';

// 对齐 report-store.cjs 的 parseStoredRecordPayload。磁盘上已经是 BattleReport，不是采集器原报。
function prepareStoredText(storageId: string, rawJson: string, saved: WeakSet<ReportRecord>): ReportRecord | null {
  try {
    const payload = JSON.parse(rawJson);
    const rec = payload?.record ?? payload;
    const seenAt = Number(rec?.seenAt);
    if (!rec?.report || typeof rec.report !== 'object' || !Number.isFinite(seenAt) || seenAt <= 0) return null;
    return prepareHistoryRecord({
      key: `saved:${storageId}`, storageId,
      label: typeof rec.label === 'string' && rec.label.trim() ? rec.label : '本地战报',
      seenAt: Math.trunc(seenAt),
      report: rec.report,
      ...(rec.manualNames && typeof rec.manualNames === 'object' ? { manualNames: rec.manualNames } : {}),
      ...(typeof rec.manualSelfSeat === 'number' ? { manualSelfSeat: rec.manualSelfSeat } : {}),
    }, saved);
  } catch {
    // 单个损坏的磁盘文件不阻断其余历史。
    return null;
  }
}

const yieldToPage = (ms = 0) => new Promise<void>(resolve => setTimeout(resolve, ms));

// 同一目录只保留最新待写快照；目录更换、卸载后忽略上一代 IPC 回执。
export class ReportPersistence {
  private generation = 0;
  private started = false;
  private hydrated = false;
  private saved = new WeakSet<ReportRecord>();
  private fingerprints = new Map<string, string>();
  private pending = new Map<string, ReportRecord>();
  private provisional?: ReportRecord;
  private awaitingHistory = new Map<string, ReportRecord>();
  private restoring?: Promise<boolean>;
  private finishPaging?: () => void;
  private deleted = new Set<string>();
  private writing?: Promise<boolean>;
  private cancelStart?: () => void;

  constructor(
    private store: ReportStoreBridge,
    private setRecords: Dispatch<SetStateAction<ReportRecords>>,
    private setConfig: (config: ReportStoreConfig) => void,
    private setHydrated: (ready: boolean) => void,
    private setError: (error: string) => void,
    private setNotice: (notice: string) => void,
    private setBusy: (busy: boolean) => void,
    private latestRecords?: () => ReportRecords,
  ) {}

  start(deferInitialLoad = false, playing = false) {
    if (this.started) return;
    const pendingStart = this.cancelStart;
    pendingStart?.();
    const load = () => { void this.restore('load'); };
    if (deferInitialLoad && !this.store.loadTextBatch) {
      const timer = playing ? undefined : window.setTimeout(load, 15000);
      this.cancelStart = () => window.clearTimeout(timer);
      return;
    }
    if (pendingStart) return load();
    // 首帧先交给首页和输入事件。最小化启动时 rAF 可能暂停，仍要恢复战报。
    const timer = window.setTimeout(load, 500);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(load);
    });
    this.cancelStart = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }

  cancel() {
    this.cancelStart?.();
    this.cancelStart = undefined;
    this.started = false;
    this.generation++;
    this.hydrated = false;
    this.pending.clear();
    this.awaitingHistory.clear();
    this.restoring = undefined;
    this.finishPaging = undefined;
  }

  async restore(action: DirectoryAction, previous: ReportRecord[] = []): Promise<boolean> {
    const wasReady = this.hydrated;
    // 延迟读取期间已经可能有本局写入。只有切库或卸载才作废旧目录的队列。
    if (action !== 'load') this.cancel();
    else if (this.restoring) return this.restoring;
    const gen = this.generation;
    const prepared: ReportRecord[] = [];
    const restoring = this.loadHistory(action, previous, wasReady, prepared).then(() => {
      if (gen !== this.generation || !this.hydrated) return false;
      if (!this.awaitingHistory.size) return true;
      // React 的 setRecords 不保证同步提交，首写也要直接用本次读取的正文认回旧 ID。
      const loaded = prepared.filter(item => !this.deleted.has(recordStorageId(item)));
      // 退出等待磁盘期间，迟到的 300 可能只触发了渲染，尚未到下一次节流保存。
      const latest = this.latestRecords?.();
      const waiting = [...this.awaitingHistory.values()].map(entry => {
        if (!latest || !awaitingReportIdentity(entry.report)) return entry;
        const current = latest.live?.key === entry.key ? latest.live : latest.history.find(item => item.key === entry.key);
        return current?.report.continuity ? current : entry;
      });
      this.awaitingHistory.clear();
      return this.persist(waiting.map(entry => resumePendingRecord(entry, loaded))).then(ok => {
        if (ok) for (const entry of waiting) this.saved.add(entry);
        return ok;
      });
    });
    this.restoring = restoring;
    const saved = await restoring;
    if (this.restoring === restoring) this.restoring = undefined;
    return saved;
  }

  private async loadHistory(action: DirectoryAction, previous: ReportRecord[], wasReady: boolean, prepared: ReportRecord[]) {
    this.cancelStart?.();
    this.cancelStart = undefined;
    this.started = true;
    const gen = this.generation;
    this.setHydrated(false);
    if (action !== 'load') {
      this.setBusy(true);
      this.setError('');
      this.setNotice('');
    }
    const before = new Set(previous.filter(item => this.saved.has(item) || item.key.startsWith('saved:')));
    const started = performance.now();
    try {
      const textOptions = this.store.loadTextBatch ? { omitRecords: true } : undefined;
      const choice = action === 'choose' ? await this.store.chooseDir({ migrate: true, ...textOptions }) : null;
      const directory = choice ?? (action === 'reset' ? await this.store.resetDir(textOptions) : null);
      if (gen !== this.generation) return;
      const switched = action !== 'load' && !choice?.canceled && !choice?.error;
      if (choice?.error) this.setError(choice.error);
      if (!switched && wasReady) {
        this.hydrated = true;
        return;
      }
      if (switched) {
        this.saved = new WeakSet<ReportRecord>();
        this.fingerprints.clear();
        this.deleted.clear();
      }
      const saved = this.saved;
      let published = 0;
      let yields = 0;
      const publish = () => {
        const first = published === 0;
        const batch = prepared.slice(published);
        published = prepared.length;
        this.setRecords(prev => {
          if (gen !== this.generation) return prev;
          const history = switched && first ? prev.history.filter(item => !before.has(item)) : prev.history;
          const loaded = batch.filter(item => !this.deleted.has(recordStorageId(item)));
          return mergePreparedHistory({ live: prev.live, history }, loaded);
        });
      };
      if (this.store.loadTextBatch && !directory?.records) {
        // 退出时分页 IPC 可能一直不返回；只在此时切到完整读取，仍由同一批历史认领待写战报。
        const finish = new Promise<undefined>(resolve => { this.finishPaging = () => resolve(undefined); });
        let offset = 0;
        let total = MAX_REPORT_HISTORY;
        while (offset < total) {
          const limit = Math.min(offset === 0 ? 2 : 8, total - offset);
          const batch = await Promise.race([this.store.loadTextBatch({ offset, limit }), finish]);
          if (gen !== this.generation) return;
          if (batch === undefined) {
            const result = await this.store.load();
            if (gen !== this.generation) return;
            const seen = new Set(prepared.map(recordStorageId));
            for (const item of result.records) {
              if (!seen.has(recordStorageId(item))) prepared.push(prepareHistoryRecord(item, saved));
            }
            this.setConfig(result.config);
            break;
          }
          if (!batch) throw new Error('战报目录不可用');
          total = Math.min(batch.total, MAX_REPORT_HISTORY);
          let sliceStart = performance.now();
          for (const { storageId, rawJson } of batch.items.slice(0, limit)) {
            const entry = prepareStoredText(storageId, rawJson, saved);
            if (entry) prepared.push(entry);
            if (performance.now() - sliceStart >= 6) {
              await yieldToPage();
              if (gen !== this.generation) return;
              sliceStart = performance.now();
              yields++;
            }
          }
          if (!offset) {
            this.setConfig(batch.config);
            // 同一身份的另一候选可能还在后页，不能按第一页的局部唯一性提前认领。
            if (!prepared.some(item => item.report.continuity && !isTerminal(item.report))) publish();
          }
          await yieldToPage();
          if (gen !== this.generation) return;
          yields++;
          const nextOffset = batch.nextOffset ?? (offset + batch.items.length);
          if (nextOffset <= offset) break;
          offset = nextOffset;
        }
      } else {
        const result = directory?.records ? { config: directory.config, records: directory.records } : await this.store.load();
        if (gen !== this.generation) return;
        let sliceStart = performance.now();
        for (const item of result.records) {
          if (performance.now() - sliceStart >= 6 || (prepared.length && prepared.length % 6 === 0)) {
            await yieldToPage();
            if (gen !== this.generation) return;
            sliceStart = performance.now();
            yields++;
          }
          prepared.push(prepareHistoryRecord(item, saved));
        }
        this.setConfig(result.config);
      }
      if (this.store.loadPending && !this.provisional) {
        const pending = await this.store.loadPending();
        if (gen !== this.generation) return;
        if (pending && !this.provisional) {
          const recovered = prepareHistoryRecord(pending, saved);
          this.provisional = recovered;
          // 正式写入已成功但进程在清槽前中断：不再展示或重写同一份草稿。
          if (prepared.some(item => this.ownsPending(item))) {
            await this.clearPending();
          } else if (!this.deleted.has(recordStorageId(recovered))) {
            saved.add(recovered);
            prepared.push(recovered);
          }
        }
      }
      if (gen !== this.generation) return;
      if (prepared.length > published || switched && !published) publish();
      this.hydrated = true;
      if (action === 'reset' && directory) this.setNotice(`已恢复默认战报路径：${directory.config.dir}`);
      if (switched && choice) this.setNotice(choice.migratedCount > 0
        ? `已切换保存路径，并自动迁移 ${choice.migratedCount} 局本地战报。`
        : '已切换本地战报保存路径。');
      console.info(`[reports] ${action}: ${prepared.length} records, ${yields} yields, ${Math.round(performance.now() - started)}ms`);
    } catch {
      if (gen !== this.generation) return;
      this.setError(action === 'choose' ? '切换保存路径失败，请确认目标文件夹可写入。'
        : action === 'reset' ? '恢复默认路径失败。' : '读取本地战报失败。');
      if (action !== 'load') {
        if (wasReady) this.hydrated = true;
        else await this.loadHistory('load', [], false, prepared);
      }
    } finally {
      if (gen === this.generation) {
        this.finishPaging = undefined;
        this.setHydrated(true);
        this.setBusy(false);
      }
    }
  }

  async remove(entry: ReportRecord) {
    const id = recordStorageId(entry);
    const gen = this.generation;
    this.deleted.add(id);
    this.pending.delete(id);
    this.awaitingHistory.delete(id);
    this.fingerprints.delete(id);
    this.setRecords(prev => removeHistoryRecord(prev, entry.key));
    if (this.ownsPending(entry)) {
      if (!await this.clearPending()) this.setError('删除暂存战报失败。');
      return;
    }
    const result = await this.store.remove(id).catch(() => ({ ok: false, config: undefined }));
    if (gen === this.generation && result.config) this.setConfig(result.config);
  }

  async open() {
    const gen = this.generation;
    this.setError('');
    const ok = await this.store.openDir().catch(() => false);
    if (gen === this.generation && !ok) this.setError('无法打开战报目录，请检查文件夹是否存在。');
  }

  private needsHistory(entry: ReportRecord) {
    // 不支持分页的旧壳允许推迟首次读盘；一旦开始读取，临时中途局也必须走认领队列。
    if (this.hydrated) return false;
    if (entry.report.continuity || (this.store.loadPending && entry.report.roundLedger && awaitingReportIdentity(entry.report))) return true;
    return (!this.store.savePending || !entry.report.roundLedger) && legacyMidJoin(entry.report)
      && (this.started || !this.cancelStart || this.store.loadTextBatch || entry.report.roundLedger);
  }

  private ownsPending(entry: ReportRecord) {
    const pending = this.provisional;
    const segment = pending?.report.roundLedger?.segment;
    return !!pending && (pending.key === entry.key || recordStorageId(pending) === recordStorageId(entry)
      || (!!segment && segment === entry.report.roundLedger?.segment));
  }

  private async clearPending() {
    const pending = this.provisional;
    const ok = await this.store.savePending!(null).then(result => result.ok, () => false);
    if (ok && pending === this.provisional) this.provisional = undefined;
    return ok;
  }

  private async writeRecord(entry: ReportRecord, id: string) {
    const record = { ...entry, storageId: id };
    // 旧采集器不输出 v2 账本，也没有迟到认领能力；切换渲染模式仍须校验正式目录写入。
    if (this.store.savePending && entry.report.roundLedger && awaitingReportIdentity(entry.report)
        && (!entry.key.startsWith('saved:') || this.ownsPending(entry))) {
      // 重开后的 306 可以只有回合壳，既不能认领旧段，也不能挤掉唯一的非空暂存。
      const old = this.provisional?.report;
      const ledger = entry.report.roundLedger;
      if (old && (old.rounds.length || old.roundLedger?.rounds.length || old.preview.length)
          && entry.report.current !== 1 && !ledger.rounds.length
          && (!ledger.segment || ledger.segment !== old.roundLedger?.segment)) {
        return { ok: true, config: undefined };
      }
      const result = await this.store.savePending(record);
      if (result.ok) this.provisional = record;
      return { ...result, config: undefined };
    }
    const result = await this.store.save(record);
    if (result.ok && this.ownsPending(entry) && !await this.clearPending()) return { ok: false, config: result.config };
    return result;
  }

  persist(entries: ReportRecord[]): Promise<boolean> {
    let waitForHistory = false;
    for (const entry of entries) {
      if (!this.hydrated && entry.key.startsWith('saved:')) continue;
      if (this.saved.has(entry) || !isPersistable(entry)) continue;
      const id = recordStorageId(entry);
      if (this.deleted.has(id)) continue;
      if (this.needsHistory(entry)) {
        this.awaitingHistory.set(id, entry);
        waitForHistory = true;
      } else this.pending.set(id, entry);
    }
    if (!this.writing) this.writing = Promise.resolve().then(() => this.writePending());
    if (waitForHistory) {
      return Promise.all([this.writing, this.restore('load')]).then(([immediate, resumed]) => immediate && resumed);
    }
    return this.writing;
  }

  private async writePending() {
    let saved = true;
    while (this.pending.size) {
      const [id, entry] = this.pending.entries().next().value!;
      this.pending.delete(id);
      const fp = fingerprintRecord(entry);
      if (this.fingerprints.get(id) === fp) {
        this.saved.add(entry);
        continue;
      }
      const gen = this.generation;
      const res = await this.writeRecord(entry, id).catch(() => ({ ok: false, config: undefined }));
      if (gen !== this.generation || this.deleted.has(id)) continue;
      if (!res.ok) {
        this.fingerprints.delete(id);
        saved = false;
      } else {
        this.fingerprints.set(id, fp);
        this.saved.add(entry);
        if (res.config) this.setConfig(res.config);
      }
      if (entry.key.startsWith('saved:') && this.pending.size) await yieldToPage(25);
    }
    this.writing = undefined;
    return saved;
  }

  async flushForRestart(latest: () => ReportRecords) {
    const gen = this.generation;
    const initial = latest();
    if (this.needsIdentity(initial)) {
      const entries = isPersistable(initial.live) ? [...initial.history, initial.live] : initial.history;
      const saving = this.persist([...this.awaitingHistory.values(), ...entries]);
      this.finishPaging?.();
      if (!await saving || !this.hydrated || gen !== this.generation) return false;
      const current = latest().live;
      if (current === initial.live || (current && this.saved.has(current))) return true;
    }
    if (!this.hydrated && !initial.history.length && !isPersistable(initial.live)) return false;
    if (!await this.persist(initial.history) || gen !== this.generation) return false;
    const { live } = latest();
    if (!isPersistable(live)) return true;
    // 节流指纹没有覆盖所有战斗字段。切档只在确认后强制补一次完整尾帧。
    this.saved.delete(live);
    this.fingerprints.delete(recordStorageId(live));
    const saved = await this.persist([live]);
    return saved && gen === this.generation;
  }

  async flushLive(entry: ReportRecord) {
    const id = recordStorageId(entry);
    this.pending.delete(id);
    if (this.saved.has(entry) || this.deleted.has(id) || this.fingerprints.get(id) === fingerprintRecord(entry)) return true;
    if (this.store.savePending || this.needsHistory(entry)) return this.persist([entry]);
    return this.store.save({ ...entry, storageId: id }).then(result => result.ok, () => false);
  }

  needsIdentity(records: ReportRecords) {
    return !this.hydrated && (this.awaitingHistory.size > 0 || [records.live, ...records.history].some(entry =>
      isPersistable(entry) && !entry.key.startsWith('saved:') && this.needsHistory(entry)));
  }

  flushOnUnload(records: ReportRecords) {
    for (const entry of records.history) {
      if (!entry.key.startsWith('saved:') && !this.saved.has(entry) && isPersistable(entry)) void this.flushLive(entry);
    }
    if (isPersistable(records.live)) void this.flushLive(records.live);
  }
}

function legacyMidJoin(report: ReportRecord['report']) {
  return awaitingReportIdentity(report) && (report.current ?? report.rounds.at(-1)?.number ?? 0) > 1;
}

function loadFallbackRecords(): ReportRecord[] {
  try {
    const raw = window.localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ReportRecord => Boolean(
      item && typeof item === 'object' && typeof item.seenAt === 'number' && item.report && Array.isArray(item.report.rounds),
    ));
  } catch {
    return [];
  }
}

function saveFallbackRecords(records: ReportRecords) {
  try {
    const all: ReportRecord[] = [];
    const seen = new Set<string>();
    for (const item of [records.live, ...records.history]) {
      if (!isPersistable(item)) continue;
      const id = recordStorageId(item);
      if (seen.has(id)) continue;
      seen.add(id);
      all.push({ ...item, key: `saved:${id}`, storageId: id });
      if (all.length >= MAX_FALLBACK_RECORDS) break;
    }
    window.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors in fallback mode.
  }
}

export function useReportPersistence({
  records,
  setRecords,
  disabled = false,
  deferInitialLoad = false,
}: {
  records: ReportRecords;
  setRecords: Dispatch<SetStateAction<ReportRecords>>;
  disabled?: boolean;
  deferInitialLoad?: boolean;
}): ReportStorageController {
  const storeApi = typeof window !== 'undefined' ? window.electronAPI?.reportStore : undefined;
  const [config, setConfig] = useState<ReportStoreConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const latestRecordsRef = useRef(records);
  latestRecordsRef.current = records;

  const [hydrated, setHydrated] = useState(false);
  const continuity = records.live?.report.continuity;
  useEffect(() => {
    if (disabled || !hydrated || !continuity) return;
    // HUD 仍跟随原生实时流；只在认领完成或 HUD 后打开时补一次同局快照。
    const channel = new BroadcastChannel(hudRecoveryChannel(continuity));
    const send = () => {
      const report = latestRecordsRef.current.live?.report;
      if (report?.continuity === continuity) channel.postMessage(report);
    };
    channel.onmessage = event => { if (event.data === 'ready') send(); };
    send();
    return () => channel.close();
  }, [disabled, hydrated, continuity, records.live?.storageId]);
  const persistence = useMemo(() => storeApi && !disabled
    ? new ReportPersistence(storeApi, setRecords, setConfig, setHydrated, setError, setNotice, setBusy, () => latestRecordsRef.current)
    : null, [disabled, storeApi, setRecords]);
  useEffect(() => {
    if (!disabled && hydrated) rememberReportNumbers(latestRecordsRef.current);
  }, [disabled, hydrated, records.live?.label, records.history]);

  // 1. 启动自动加载已落盘战报（桌面优先本地目录，旧壳或浏览器回退 localStorage）
  useEffect(() => {
    if (disabled) {
      setHydrated(false);
      setBusy(false);
      return;
    }
    if (persistence) return () => persistence.cancel();
    setHydrated(true);
    const localSaved = loadFallbackRecords();
    if (localSaved.length > 0) {
      setRecords(prev => mergeLoadedHistory(prev, localSaved));
    }
  }, [disabled, setRecords, persistence]);
  const defer = deferInitialLoad && !storeApi?.loadTextBatch;
  const playing = defer && !!records.live && records.live.report.livePhase !== 'end';
  useEffect(() => {
    persistence?.start(defer, playing);
  }, [persistence, defer, playing]);

  // 2. 历史归档 / 手动改名 / 席位确认立刻落盘（仅监听 records.history，避免 4Hz live 包触发全量扫描）
  useEffect(() => {
    if (disabled || (!persistence && !hydrated)) return;
    if (persistence) void persistence.persist(records.history);
    else saveFallbackRecords(latestRecordsRef.current);
  }, [disabled, hydrated, persistence, records.history]);

  // 3. 实时对局节流落盘（1.2s）+ 退出前兜底刷盘
  useEffect(() => {
    if (disabled || (!persistence && !hydrated) || !isPersistable(records.live)) return;
    // A trailing debounce never fires while snapshots arrive every 250ms.
    const timer = window.setInterval(() => {
      const target = latestRecordsRef.current.live;
      if (!persistence) saveFallbackRecords(latestRecordsRef.current);
      else if (target && (storeApi?.savePending || !(target.report.roundLedger && legacyMidJoin(target.report)))) {
        void persistence.persist([target]);
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [disabled, hydrated, persistence, records.live?.key, records.live?.storageId, !!records.live?.report.rounds.length, !!records.live?.report.telemetry?.operators?.length]);

  useEffect(() => {
    if (!persistence) return;
    const subscribe = window.electronAPI?.reportStore?.onFlushReports
      ?? window.electronAPI?.renderCompatibility?.onFlushReports;
    return subscribe?.(
      () => persistence.flushForRestart(() => latestRecordsRef.current),
    );
  }, [persistence]);

  useEffect(() => {
    if (disabled) return;
    const onUnload = () => {
      const cur = latestRecordsRef.current;
      if (!persistence) saveFallbackRecords(cur);
      else persistence.flushOnUnload(cur);
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [disabled, persistence]);

  const chooseDir = useCallback(async () => {
    if (!busy && persistence) await persistence.restore('choose', latestRecordsRef.current.history);
  }, [busy, persistence]);

  const resetDir = useCallback(async () => {
    if (!busy && persistence) await persistence.restore('reset', latestRecordsRef.current.history);
  }, [busy, persistence]);

  const openDir = useCallback(async () => {
    if (persistence) await persistence.open();
  }, [persistence]);

  const deleteRecord = useCallback(async (entry: ReportRecord) => {
    setError('');
    setNotice('');
    if (persistence) await persistence.remove(entry);
    else setRecords(prev => removeHistoryRecord(prev, entry.key));
  }, [setRecords, persistence]);

  return useMemo(() => ({
    config,
    nativeSupported: Boolean(storeApi),
    initializing: !disabled && !!storeApi && !hydrated,
    busy,
    notice,
    error,
    chooseDir,
    resetDir,
    openDir,
    deleteRecord,
  }), [busy, chooseDir, config, deleteRecord, disabled, error, hydrated, notice, openDir, resetDir, storeApi]);
}
