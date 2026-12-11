// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Cpu, Download, Link2, Radio, RefreshCw, Swords, Unlink, Usb, Wifi } from 'lucide-react';
import { readBattleReport, type BattleReport } from '../desktop/battleReportData';
import { isSeatEliminatedInRound } from '../desktop/battleRoundOutcome';
import { formatTelemetryRate, formatTelemetryTotal } from '../desktop/combatTelemetry';
import type { MobileCaptureState } from './MobileCapturePanel';
import { isOverlayRuntime } from './RoundSync';
import { parseLanCompanionInput } from './webCompanionModel';

export interface MobileLanPayload {
  seq: number;
  at: number;
  hostKind?: string;
  product?: string;
  productName?: string;
  status?: string;
  reportEnded?: boolean;
  guide?: {
    bannedCovenants?: string[];
    bannedOperators?: string[];
    currentRound?: number;
    selectedCompId?: string;
    compTitle?: string;
    paceTip?: string;
    extra?: Record<string, unknown>;
  };
  report?: unknown;
  mobileCapture?: MobileCaptureState | null;
}

export interface MobileLanBridgeState {
  active: boolean;
  status: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  host: string;
  port: number;
  error: string;
  lastSyncAt: number;
  peerProduct: string;
  payload: MobileLanPayload | null;
}

export interface MobileLanHostState {
  enabled: boolean;
  port: number;
  pin: string;
  addresses: string[];
  peerCount: number;
  lastSyncAt: number;
  error: string;
}

declare global {
  interface Window {
    PRTSLan?: {
      getState(): string;
      connect(hostPort: string, pin: string): boolean;
      disconnect(): void;
    };
    PRTSLanHost?: {
      getState(): string;
      setEnabled(enabled: boolean): string;
      refreshPin(): string;
      syncGuide(guideJson: string): void;
    };
    PRTSOverlay?: {
      getCurrentRound?(): number;
      updateStrip(round: number, headline: string, detail: string): void;
      updateStripFull?(round: number, tier: number, headline: string, grabHint: string, detail: string): void;
      updateStripV2?(
        round: number, tier: number, prevTier: number, headline: string, grabHint: string,
        progressText: string, banWarning: string, loadoutHint: string, fallbackAdvice: string, detail: string,
      ): void;
      enterStrip(locked: boolean): void;
      setFocusable?(focusable: boolean): void;
      stopScreenShare?(): void;
    };
    PRTSDisplay?: {
      setSecondScreenMode?(enabled: boolean): void;
    };
  }
}

export function isSecondScreenActive(lan: MobileLanBridgeState | null): boolean {
  if (!lan || !lan.active) return false;
  return lan.status === 'connected' || (lan.status === 'reconnecting' && Boolean(lan.payload));
}

function parseLanHostState(raw: string | undefined): MobileLanHostState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<MobileLanHostState>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      enabled: Boolean(parsed.enabled),
      port: typeof parsed.port === 'number' && Number.isFinite(parsed.port) ? parsed.port : 39527,
      pin: typeof parsed.pin === 'string' ? parsed.pin : '',
      addresses: Array.isArray(parsed.addresses) ? parsed.addresses.filter((x): x is string => typeof x === 'string') : [],
      peerCount: typeof parsed.peerCount === 'number' && Number.isFinite(parsed.peerCount) ? parsed.peerCount : 0,
      lastSyncAt: typeof parsed.lastSyncAt === 'number' ? parsed.lastSyncAt : 0,
      error: typeof parsed.error === 'string' ? parsed.error : '',
    };
  } catch {
    return null;
  }
}

export function useOverlayInputFocus(overlay: boolean) {
  useEffect(() => {
    if (!overlay || !window.PRTSOverlay?.setFocusable) return;
    let blurTimer: number | null = null;
    const isTextInput = (el: EventTarget | null) =>
      (el instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(el.type))
      || el instanceof HTMLTextAreaElement;
    const onFocusIn = (ev: FocusEvent) => {
      if (isTextInput(ev.target)) {
        if (blurTimer !== null) { window.clearTimeout(blurTimer); blurTimer = null; }
        window.PRTSOverlay?.setFocusable?.(true);
      }
    };
    const onFocusOut = () => {
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        blurTimer = null;
        if (!isTextInput(document.activeElement)) {
          window.PRTSOverlay?.setFocusable?.(false);
        }
      }, 90);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.PRTSOverlay?.setFocusable?.(false);
    };
  }, [overlay]);
}

export function useMobileLanHost(pollEnabled = true) {
  const bridge = typeof window !== 'undefined' ? window.PRTSLanHost : undefined;
  const initialRaw = (() => {
    if (!bridge) return '';
    try { return bridge.getState() || ''; } catch { return ''; }
  })();
  const [hostState, setHostState] = useState<MobileLanHostState | null>(() => parseLanHostState(initialRaw));
  const [docHidden, setDocHidden] = useState(() => typeof document !== 'undefined' && Boolean(document.hidden));
  const lastRawRef = useRef(initialRaw);
  const lastGuideJsonRef = useRef('');
  const overlayRuntime = isOverlayRuntime();
  const hostActive = Boolean(hostState?.enabled);
  const pollIntervalMs = overlayRuntime && docHidden && !hostActive ? 1500 : 1000;

  const poll = useCallback((force = false) => {
    if (!bridge) return;
    if (!force && !overlayRuntime && typeof document !== 'undefined' && document.hidden) return;
    try {
      const raw = bridge.getState();
      if (!force && (!raw || raw === lastRawRef.current)) return;
      lastRawRef.current = raw;
      const next = parseLanHostState(raw);
      if (next) setHostState(next);
    } catch {
      // ignore bridge parse error
    }
  }, [bridge, overlayRuntime]);

  useEffect(() => {
    if (!bridge || !pollEnabled) return;
    poll(false);
    const timer = setInterval(() => poll(false), pollIntervalMs);
    const onVisible = () => {
      const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
      setDocHidden(hidden);
      if (!hidden) poll(true);
    };
    const onExpanded = () => {
      poll(true);
    };
    window.addEventListener('prts-overlay-expanded', onExpanded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      clearInterval(timer);
      window.removeEventListener('prts-overlay-expanded', onExpanded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [bridge, poll, pollEnabled, pollIntervalMs]);

  const setEnabled = useCallback((enabled: boolean) => {
    if (!bridge) return null;
    try {
      if (enabled) lastGuideJsonRef.current = '';
      const raw = bridge.setEnabled(enabled);
      lastRawRef.current = raw || '';
      const next = parseLanHostState(raw);
      if (next) setHostState(next);
      return next;
    } catch {
      return null;
    }
  }, [bridge]);

  const refreshPin = useCallback(() => {
    if (!bridge) return null;
    try {
      const raw = bridge.refreshPin();
      lastRawRef.current = raw || '';
      const next = parseLanHostState(raw);
      if (next) setHostState(next);
      return next;
    } catch {
      return null;
    }
  }, [bridge]);

  const syncGuide = useCallback((guide: {
    bannedCovenants?: string[];
    currentRound?: number;
    selectedCompId?: string;
    compTitle?: string;
    paceTip?: string;
  }) => {
    if (!bridge) return;
    const payload = JSON.stringify({
      bannedCovenants: Array.isArray(guide.bannedCovenants) ? guide.bannedCovenants : [],
      currentRound: typeof guide.currentRound === 'number' && Number.isFinite(guide.currentRound)
        ? Math.max(1, Math.min(15, Math.trunc(guide.currentRound)))
        : 1,
      selectedCompId: guide.selectedCompId ?? '',
      compTitle: guide.compTitle ?? '',
      paceTip: guide.paceTip ?? '',
    });
    if (payload === lastGuideJsonRef.current) return;
    lastGuideJsonRef.current = payload;
    try {
      bridge.syncGuide(payload);
    } catch {
      // ignore bridge write error
    }
  }, [bridge]);

  return {
    hostState,
    supported: Boolean(bridge),
    setEnabled,
    refreshPin,
    syncGuide,
    poll,
  };
}

export function buildLanJournalImportPayload(
  pcReport: BattleReport,
  mobileBoss?: MobileCaptureState['boss'] | null,
): string | null {
  type JournalRow = { leaks?: number; helps?: number; boss?: number; note?: string };
  const roundsPayload: Record<string, JournalRow> = {};
  const selfSeat = pcReport.self;
  const outTotals = new Map<number, number>();
  const inTotals = new Map<number, number>();
  const latestRound = pcReport.current || pcReport.rounds.at(-1)?.number || 1;

  for (const r of pcReport.rounds) {
    const selfElim = selfSeat ? isSeatEliminatedInRound(pcReport, selfSeat, r.number) : false;
    const teamLeaks = Object.values(r.leaks).reduce((a, b) => a + b, 0);
    const myHelps = selfSeat ? (r.assists[selfSeat] ?? 0) : Object.values(r.assists).reduce((a, b) => a + b, 0);
    const bossDamageSum = Object.values(r.bossDamage).reduce((a, b) => a + b, 0);
    const bossOfficialSum = r.bossOfficial.reduce((a, b) => a + b.damage, 0);
    let teamBoss = bossOfficialSum > 0 ? bossOfficialSum : bossDamageSum;
    if (teamBoss <= 0 && r.number === latestRound && mobileBoss?.teamDamage && mobileBoss.teamDamage > 0) {
      teamBoss = Math.round(mobileBoss.teamDamage);
    }
    if (selfSeat) {
      for (const p of r.assistPairs) {
        if (p.killer === selfSeat && p.owner !== selfSeat) outTotals.set(p.owner, (outTotals.get(p.owner) ?? 0) + p.count);
        if (p.owner === selfSeat && p.killer !== selfSeat) inTotals.set(p.killer, (inTotals.get(p.killer) ?? 0) + p.count);
      }
    }
    const roundTeleOps = pcReport.telemetry?.rounds[r.number]?.operators.slice(0, 3) ?? [];
    const teleSummary = roundTeleOps.length
      ? roundTeleOps.map(o => `${o.name} ${formatTelemetryTotal(o.totalDamage)}${o.activeDps != null ? `(${formatTelemetryRate(o.activeDps)})` : ''}`).join(' · ')
      : '';
    const note = [selfElim ? '已淘汰' : '', teleSummary].filter(Boolean).join(' · ');
    roundsPayload[String(r.number)] = {
      ...(selfElim ? {} : { leaks: r.selfLeaks ?? (selfSeat ? r.leaks[selfSeat] : undefined) ?? teamLeaks }),
      helps: myHelps,
      ...(teamBoss > 0 ? { boss: teamBoss } : {}),
      ...(note ? { note } : {}),
    };
  }

  if (!Object.keys(roundsPayload).length && pcReport.telemetry?.operators.length) {
    const top = pcReport.telemetry.operators.slice(0, 4);
    roundsPayload['1'] = {
      leaks: 0,
      helps: 0,
      boss: Math.round(pcReport.telemetry.teamTotalDamage),
      note: top.map(o => `${o.name} ${formatTelemetryTotal(o.totalDamage)}(${formatTelemetryRate(o.activeDps)})`).join(' · '),
    };
  }
  if (!Object.keys(roundsPayload).length) return null;

  const seatLabel = (s: number) => pcReport.names[s]?.trim() || `${s}号`;
  const iHelped = [...outTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([s, count]) => ({ name: seatLabel(s), count }));
  const helpedMe = [...inTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([s, count]) => ({ name: seatLabel(s), count }));

  return JSON.stringify({
    current: latestRound,
    ended: pcReport.rounds.at(-1)?.phase === 'end',
    iHelped,
    helpedMe,
    rounds: roundsPayload,
  });
}

export function useMobileLanSync(
  onSyncGuide?: (data: { bannedCovenants: string[]; round: number; selectedCompId?: string }) => void,
  enabled = true,
) {
  const bridge = typeof window !== 'undefined' ? window.PRTSLan : undefined;
  const [lan, setLan] = useState<MobileLanBridgeState | null>(null);
  const [docHidden, setDocHidden] = useState(() => typeof document !== 'undefined' && Boolean(document.hidden));
  const lastRawRef = useRef('');
  const lastAppliedSeq = useRef<number>(0);
  const overlayRuntime = isOverlayRuntime();
  const lanActive = Boolean(lan?.active);
  const pollIntervalMs = overlayRuntime && docHidden && !lanActive ? 1500 : 1000;

  const poll = useCallback((force = false) => {
    if (!bridge) return;
    if (!force && !overlayRuntime && typeof document !== 'undefined' && document.hidden) return;
    try {
      const raw = bridge.getState();
      if (!force && (!raw || raw === lastRawRef.current)) return;
      lastRawRef.current = raw;
      const next = JSON.parse(raw) as MobileLanBridgeState;
      setLan(next);
      if (next.status === 'connected' && next.payload && next.payload.seq !== lastAppliedSeq.current) {
        lastAppliedSeq.current = next.payload.seq;
        if (onSyncGuide) {
          let reportBans: string[] = [];
          let reportRound = 0;
          try {
            if (next.payload.report) {
              const parsed = readBattleReport(next.payload.report, { assumeCurrentSeason: true });
              reportBans = parsed.bannedCovenants;
              reportRound = parsed.current || parsed.rounds.at(-1)?.number || 0;
            }
          } catch {}
          const bans = reportBans.length
            ? reportBans
            : (next.payload.guide?.bannedCovenants ?? []);
          const round = reportRound || next.payload.guide?.currentRound || 0;
          if (bans.length > 0 || round > 0) {
            onSyncGuide({
              bannedCovenants: bans,
              round: round || 1,
              selectedCompId: next.payload.guide?.selectedCompId,
            });
          }
        }
      }
    } catch {
      // ignore bridge parse error
    }
  }, [bridge, onSyncGuide, overlayRuntime]);

  useEffect(() => {
    if (!bridge || !enabled) return;
    poll(false);
    const timer = setInterval(() => poll(false), pollIntervalMs);
    const onVisible = () => {
      const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
      setDocHidden(hidden);
      if (!hidden) poll(true);
    };
    const onExpanded = () => {
      poll(true);
    };
    window.addEventListener('prts-overlay-expanded', onExpanded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      clearInterval(timer);
      window.removeEventListener('prts-overlay-expanded', onExpanded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [bridge, enabled, poll, pollIntervalMs]);

  const connect = useCallback((hostPort: string, pin: string) => {
    if (!bridge) return false;
    const ok = bridge.connect(hostPort, pin);
    poll(true);
    return ok;
  }, [bridge, poll]);

  const disconnect = useCallback(() => {
    if (!bridge) return;
    bridge.disconnect();
    window.PRTSDisplay?.setSecondScreenMode?.(false);
    poll(true);
  }, [bridge, poll]);

  return { lan, supported: Boolean(bridge), connect, disconnect, poll };
}

export function MobileLanPanel({
  onSyncGuide,
  onImportReport,
  sharedLan,
  onConnect,
  onDisconnect,
  sharedHost,
  hostSupported,
  onToggleHost,
  onRefreshHostPin,
  defaultExpanded = false,
}: {
  onSyncGuide?: (data: { bannedCovenants: string[]; round: number; selectedCompId?: string }) => void;
  onImportReport?: (report: BattleReport) => void;
  sharedLan?: MobileLanBridgeState | null;
  onConnect?: (hostPort: string, pin: string) => boolean;
  onDisconnect?: () => void;
  sharedHost?: MobileLanHostState | null;
  hostSupported?: boolean;
  onToggleHost?: (enabled: boolean) => MobileLanHostState | null | void;
  onRefreshHostPin?: () => MobileLanHostState | null | void;
  defaultExpanded?: boolean;
}) {
  const internal = useMobileLanSync(sharedLan === undefined ? onSyncGuide : undefined, sharedLan === undefined);
  const internalHost = useMobileLanHost(sharedHost === undefined);
  const lan = sharedLan !== undefined ? sharedLan : internal.lan;
  const connect = onConnect ?? internal.connect;
  const disconnect = onDisconnect ?? internal.disconnect;
  const hostState = sharedHost !== undefined ? sharedHost : internalHost.hostState;
  const hasHostBridge = hostSupported !== undefined ? hostSupported : internalHost.supported;
  const toggleHost = onToggleHost ?? internalHost.setEnabled;
  const refreshHostPin = onRefreshHostPin ?? internalHost.refreshPin;

  const [hostInput, setHostInput] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [panelMode, setPanelMode] = useState<'client' | 'host'>(() => (hostState?.enabled && !lan?.active ? 'host' : 'client'));
  const [copiedAddr, setCopiedAddr] = useState('');

  useEffect(() => {
    if (lan?.host) {
      setHostInput(prev => prev || `${lan.host}:${lan.port || 39527}`);
    }
  }, [lan?.host, lan?.port]);

  if (!internal.supported && !hasHostBridge && sharedLan === undefined && sharedHost === undefined) return null;

  let liveReport: BattleReport | null = null;
  try {
    if (lan?.payload?.report) liveReport = readBattleReport(lan.payload.report, { assumeCurrentSeason: true });
  } catch {
    liveReport = null;
  }
  const topOps = (liveReport?.telemetry?.operators ?? []).filter(o => o.totalDamage > 0).slice(0, 4);
  const mobileBoss = lan?.payload?.mobileCapture?.boss;
  const mobileBossPlayers = mobileBoss?.players ?? [];
  const connected = lan?.status === 'connected';
  const isTabletHost = lan?.payload?.hostKind === 'android';
  const hostActive = Boolean(hostState?.enabled);

  const copyAddr = async (addr: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(addr);
      } else if (typeof document !== 'undefined') {
        const ta = document.createElement('textarea');
        ta.value = addr;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedAddr(addr);
      setTimeout(() => setCopiedAddr(''), 1800);
    } catch {
      setCopiedAddr('');
    }
  };

  const headerTitle = connected
    ? `${isTabletHost ? '已连平板副屏' : '已连电脑副屏'} · ${lan?.peerProduct || (isTabletHost ? 'Android' : 'PC')}`
    : hostActive
      ? `本机副屏主机运行中（已连 ${hostState?.peerCount ?? 0} 台）`
      : '连接电脑 / 平板副屏（自动横屏）';

  const toggleLabel = connected
    ? (expanded ? '收起设置' : '配对详情')
    : hostActive
      ? (expanded ? '收起主机' : '主机详情')
      : (expanded ? '收起' : '连接 / 投屏');

  const showHeader = !defaultExpanded;
  const isExpanded = defaultExpanded || expanded || lan?.status === 'error' || lan?.status === 'connecting' || lan?.status === 'reconnecting';
  const hasTopConnectedBlock = connected && (topOps.length > 0 || mobileBossPlayers.length > 0 || Boolean(liveReport && onImportReport));

  return (
    <section className={`m-card m-lan-card${connected || hostActive ? ' is-active' : ''}${defaultExpanded ? ' is-headless' : ''}`}>
      {showHeader && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13.5px' }}>
            <Wifi size={15} />
            {headerTitle}
          </strong>
          <button
            type="button"
            className="m-text-button"
            style={{ minHeight: '30px', padding: '2px 0', flexShrink: 0, whiteSpace: 'nowrap' }}
            onClick={() => setExpanded(!expanded)}
          >
            {toggleLabel}
          </button>
        </div>
      )}

      {connected && topOps.length > 0 && (
        <div
          style={{
            display: 'grid',
            gap: '4px',
            marginTop: showHeader ? '8px' : 0,
            paddingTop: showHeader ? '6px' : 0,
            borderTop: showHeader ? '1px solid #26313d' : undefined,
          }}
        >
          <small className="m-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <Cpu size={12} />PC 实时伤害排行（秒伤）
          </small>
          {topOps.map((op, i) => (
            <div key={op.charId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px' }}>
              <span>{i + 1}. <strong>{op.name}</strong></span>
              <span style={{ fontFamily: 'var(--font-mono)', color: '#ebd65c' }}>
                {formatTelemetryTotal(op.totalDamage)}
                {op.activeDps != null ? ` (${formatTelemetryRate(op.activeDps)})` : ''}
              </span>
            </div>
          ))}
        </div>
      )}

      {connected && topOps.length === 0 && mobileBossPlayers.length > 0 && (
        <div
          style={{
            display: 'grid',
            gap: '4px',
            marginTop: showHeader ? '8px' : 0,
            paddingTop: showHeader ? '6px' : 0,
            borderTop: showHeader ? '1px solid #26313d' : undefined,
          }}
        >
          <small className="m-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <Swords size={12} />{mobileBoss?.name || 'Boss'} · 4人伤害排行
          </small>
          {mobileBossPlayers.slice(0, 4).map(p => {
            const rawPct = typeof p.bossHpPct === 'number' && Number.isFinite(p.bossHpPct)
              ? p.bossHpPct
              : (Number.isFinite(p.sharePct) ? p.sharePct : 0);
            const pct = Math.max(0, Math.min(100, Math.floor(rawPct)));
            return (
              <div key={p.seat} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px' }}>
                <span style={{ color: p.isSelf ? '#ffe600' : undefined }}>#{p.rank} <strong>{p.isSelf ? '我·' : ''}{p.name}</strong></span>
                <span style={{ fontFamily: 'var(--font-mono)', color: '#ebd65c' }}>
                  {formatTelemetryTotal(p.damage)} ({pct}%)
                </span>
              </div>
            );
          })}
        </div>
      )}

      {connected && liveReport && onImportReport && (
        <button
          type="button"
          className="m-primary m-wide"
          style={{ marginTop: showHeader || topOps.length > 0 || mobileBossPlayers.length > 0 ? '8px' : 0 }}
          onClick={() => onImportReport(liveReport!)}
        >
          <Download size={15} />同步{isTabletHost ? '主端' : '电脑端'}战报至本机并可存相册
        </button>
      )}

      {isExpanded && (
        <div style={{ display: 'grid', gap: '8px', marginTop: showHeader || hasTopConnectedBlock ? '8px' : 0 }}>
          <div
            role="tablist"
            aria-label="无线副屏角色切换"
            className="m-lan-role-tabs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={panelMode === 'client'}
              className="m-lan-role-tab is-client"
              title="作为副屏连接电脑或平板主机"
              onClick={() => setPanelMode('client')}
            >
              作为副屏 · 连电脑
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={panelMode === 'host'}
              className="m-lan-role-tab is-host"
              title="作为主机将本机战况投屏至副屏设备"
              onClick={() => setPanelMode('host')}
            >
              作为主机 · 投副屏
            </button>
          </div>

          {panelMode === 'client' ? (
            <>
              <p className="m-footnote" style={{ margin: 0 }}>
                在电脑端「无线副屏」或平板端「作为主机」获取内网地址与 4 位配对码；无 Wi-Fi 时支持 PC 数据线 USB 直连（<code>127.0.0.1:39527</code>）。连接成功后手机自动切入全屏横屏专用副屏。
              </p>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <input
                  className="m-input"
                  style={{ flex: '1 1 160px', margin: 0 }}
                  aria-label="电脑或平板局域网地址"
                  placeholder="例如 192.168.1.10:39527 或粘贴直连链接"
                  value={hostInput}
                  onChange={e => {
                    const raw = e.target.value;
                    if (/https?:\/\//i.test(raw) || raw.includes('?pin=') || raw.includes('?p=')) {
                      const parsed = parseLanCompanionInput(raw);
                      if (parsed) {
                        setHostInput(parsed.hostPort);
                        if (parsed.pin) setPinInput(parsed.pin);
                        return;
                      }
                    }
                    setHostInput(raw);
                  }}
                />
                <button
                  type="button"
                  className="m-secondary m-lan-usb-btn"
                  onClick={() => setHostInput('127.0.0.1:39527')}
                >
                  <Usb size={13} />填入 USB 直连 (127.0.0.1:39527)
                </button>
              </div>
              <input
                className="m-input"
                style={{ margin: 0 }}
                aria-label="4位配对码"
                inputMode="numeric"
                maxLength={4}
                placeholder="4 位数字配对码"
                value={pinInput}
                onChange={e => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
              />
              {lan?.error && <p className="m-warning" style={{ margin: 0 }}>{lan.error}</p>}
              <div className="m-two-buttons" style={{ margin: 0 }}>
                {lan?.active ? (
                  <button type="button" className="m-secondary" onClick={disconnect}>
                    <Unlink size={15} />断开副屏
                  </button>
                ) : (
                  <button
                    type="button"
                    className="m-primary"
                    onClick={() => { connect(hostInput, pinInput); }}
                  >
                    <Link2 size={15} />配对并进入横屏副屏
                  </button>
                )}
              </div>
            </>
          ) : hasHostBridge ? (
            <div style={{ display: 'grid', gap: '8px' }}>
              {(() => {
                const noLanIp = hostActive && (hostState?.addresses?.length ?? 0) === 0;
                return (
                  <div className={`m-lan-host-status${hostActive ? (noLanIp ? ' is-warn' : ' is-active') : ''}`}>
                    <div className="m-lan-host-status-meta">
                      <strong className="m-lan-host-status-title">
                        <Radio size={13} color={hostActive ? (noLanIp ? '#fbbf24' : '#34d399') : '#94a3b8'} style={{ flexShrink: 0 }} />
                        <span>
                          {!hostActive
                            ? '本机副屏广播未开启'
                            : noLanIp
                              ? '未连 Wi-Fi/热点 · 仅限 USB 直连'
                              : `广播运行中 · 已连 ${hostState?.peerCount ?? 0} 台`}
                        </span>
                      </strong>
                      <small className="m-muted">
                        {!hostActive
                          ? '开启后本机将作为局域网战术主机'
                          : noLanIp
                            ? '当前未检测到局域网 IPv4（如纯 5G 流量），请开启 Wi-Fi 或个人热点供副屏连接'
                            : '手机填写下方地址与配对码即可投屏'}
                      </small>
                    </div>
                    <button
                      type="button"
                      className={`${hostActive ? 'm-secondary' : 'm-primary'} m-lan-host-toggle-btn`}
                      onClick={() => toggleHost(!hostActive)}
                    >
                      {hostActive ? '停止广播' : '开启广播'}
                    </button>
                  </div>
                );
              })()}

              {hostState?.error && <p className="m-warning" style={{ margin: 0 }}>{hostState.error}</p>}

              {hostState && (
                <div className={`m-lan-host-box${defaultExpanded ? ' is-modal-stack' : ''}`}>
                  <div className="m-lan-host-addr-col">
                    <small className="m-muted">本机 Wi-Fi / 热点地址（点击复制）</small>
                    {hostState.addresses.length > 0 ? (
                      <div className="m-lan-ip-list">
                        {hostState.addresses.map(ip => {
                          const target = `${ip}:${hostState.port || 39527}`;
                          return (
                            <button
                              key={ip}
                              type="button"
                              className="m-secondary m-lan-ip-btn"
                              title={`点击复制 ${target}`}
                              onClick={() => void copyAddr(target)}
                            >
                              {copiedAddr === target ? <Check size={12} style={{ flexShrink: 0 }} /> : <Copy size={12} style={{ flexShrink: 0 }} />}
                              <span className="m-lan-ip-text">{target}</span>
                              {copiedAddr === target && <small className="m-lan-ip-copied">已复制</small>}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <small className="m-muted">暂未检测到局域网 IPv4，请开启 Wi-Fi 或个人热点</small>
                    )}
                  </div>

                  <div className="m-lan-pin-box">
                    <div className="m-lan-pin-meta">
                      <small className="m-lan-pin-label">配对码</small>
                      <strong className="m-lan-pin-code">
                        {hostState.pin || '----'}
                      </strong>
                    </div>
                    <button
                      type="button"
                      className="m-secondary m-lan-pin-refresh"
                      onClick={() => refreshHostPin()}
                    >
                      <RefreshCw size={11} style={{ flexShrink: 0 }} />换码
                    </button>
                  </div>
                </div>
              )}

              <p className="m-footnote" style={{ margin: 0 }}>
                平板打方舟建议同时开启「本机实时抓包」，手机连同一 Wi-Fi 或热点填入上方地址与配对码即变横屏副屏。
              </p>
            </div>
          ) : (
            <p className="m-warning" style={{ margin: 0 }}>
              开启本机副屏广播需安装新版 Android 客户端安装包；当前可直接切回「作为副屏」连接电脑或已装新版的平板。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
