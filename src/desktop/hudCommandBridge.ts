// 青逝痕 Tenkinoko 制作
import type { HudOverlayAction, HudOverlayBridge, ReportFeed } from './battleReports';
import type { BattleReport } from './battleReportData';
import type { DispatchSelection } from './dispatchAdvisor';

export const HUD_CMD_NEW_MATCH_SENTINEL = '__prts_cmd__:new-match';
export const HUD_CMD_STORAGE_KEY = 'prts:hud-command-bridge:v1';
export const HUD_DISPATCH_PREFIX = '__prts_cmd__:dispatch:';

export type DispatchRequest = DispatchSelection & { matchId?: number };

export function dispatchFeed(feed: Pick<ReportFeed, 'overlaySession' | 'report'> | null, report: BattleReport | null) {
  const sessionKey = feed?.overlaySession;
  // 新壳换窗时会明确撤销会话，但仍携带旧战报。老壳没有会话字段。
  if (sessionKey === '' || !report) return { sessionKey, report: null, raw: null };
  return { sessionKey, report, raw: feed?.report };
}

export function parseHudDispatch(action: HudOverlayAction): DispatchRequest | null {
  if (action.type === 'select-comp' && typeof action.compId === 'string' && action.compId.startsWith(HUD_DISPATCH_PREFIX)) {
    const [item, flags, match, encodedPick, encodedSource, ...rest] = action.compId.slice(HUD_DISPATCH_PREFIX.length).split(':');
    if (action.compId.length > 120 || rest.length || encodedSource === undefined || !/^[01]{4}$/.test(flags) || !/^\d*$/.test(match)) return null;
    let pick: string, source: string;
    try {
      pick = decodeURIComponent(encodedPick);
      source = decodeURIComponent(encodedSource);
    } catch {
      return null; // 旧桥可能截断百分号编码。
    }
    return parseHudDispatch({ type: 'open-dispatch', item: item as DispatchSelection['item'], pick, source,
      matchId: match ? Number(match) : undefined, forward: flags[0] === '1', elite: flags[1] === '1',
      allTiers: flags[2] === '1', special: flags[3] === '1' });
  }
  const { item, matchId } = action;
  if (action.type !== 'open-dispatch' || !item || !['pager', 'phone', 'record', 'beacon'].includes(item)) return null;
  const name = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 32) : '';
  return {
    item, forward: action.forward === true, pick: name(action.pick), source: name(action.source),
    elite: item === 'phone' && action.elite === true, allTiers: item === 'phone' && action.allTiers === true,
    special: item === 'phone' && action.special === true,
    ...(Number.isSafeInteger(matchId) ? { matchId } : {}),
  };
}

export async function openHudDispatch(hud: Pick<HudOverlayBridge, 'dispatchAction'> | undefined, selection: DispatchRequest) {
  if (!hud?.dispatchAction) return false;
  const action = parseHudDispatch({ ...selection, type: 'open-dispatch' });
  if (!action) return false;
  if ((await hud.dispatchAction({ type: 'open-dispatch', ...action })).ok) return true;
  // 旧底壳只放行 select-comp，保留在其 120 字符上限内，主窗先截获再处理普通选阵。
  const flags = [action.forward, action.elite, action.allTiers, action.special].map(Number).join('');
  const compId = HUD_DISPATCH_PREFIX + [action.item, flags, action.matchId,
    encodeURIComponent(action.pick), encodeURIComponent(action.source)].join(':');
  if (compId.length > 120) return false;
  return (await hud.dispatchAction({ type: 'select-comp', compId })).ok;
}

export function isHudNewMatchAction(action: HudOverlayAction | null | undefined): boolean {
  if (!action || typeof action !== 'object') return false;
  if (action.type === 'new-match') return true;
  if (action.type === 'select-comp' && typeof action.compId === 'string' && action.compId.trim() === HUD_CMD_NEW_MATCH_SENTINEL) {
    return true;
  }
  return false;
}

/**
 * 从 HUD 悬浮窗向主窗口发送「重新开局」指令（零抢焦点）：
 * 1. 优先走原生 `new-match` 动作白名单；
 * 2. 若当前运行在已发行的 3.1.2 旧底壳上返回 `{ ok: false }`，自动平滑回退到已放行的
 *    `select-comp` 哨兵载荷 + localStorage 同步事件，确保 3.1.2 纯前端热更即刻可用。
 */
export async function dispatchHudNewMatch(hudApi?: Pick<HudOverlayBridge, 'dispatchAction'> | null): Promise<boolean> {
  let delivered = false;
  if (hudApi?.dispatchAction) {
    try {
      const res = await hudApi.dispatchAction({ type: 'new-match' });
      if (res && res.ok) delivered = true;
    } catch {
      // ignore and fall back below
    }
    if (!delivered) {
      try {
        const res = await hudApi.dispatchAction({ type: 'select-comp', compId: HUD_CMD_NEW_MATCH_SENTINEL });
        if (res && res.ok) delivered = true;
      } catch {
        // ignore and fall back to storage bridge
      }
    }
  }
  if (!delivered) {
    try {
      localStorage.setItem(HUD_CMD_STORAGE_KEY, JSON.stringify({ type: 'new-match', ts: Date.now() }));
      delivered = true;
    } catch {
      // ignore storage errors
    }
  }
  return delivered;
}
