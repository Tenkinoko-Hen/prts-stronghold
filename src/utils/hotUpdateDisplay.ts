import type { HotUpdateState, MirrorChyanState } from '../desktop/battleReports';
import { classifyNetworkError } from '../shared/networkErrorFormat';

export function parseHotPatchSuffix(version?: string | null): string | null {
  const match = version?.match(/^\d+\.\d+\.\d+-p(\d+)$/);
  return match ? `P${match[1]}` : null;
}

export function formatHotPatchLabel(version?: string | null): string {
  const suffix = parseHotPatchSuffix(version);
  if (suffix) return `补丁 ${suffix}`;
  return version ? `v${version}` : '';
}

function normalizeVersionToken(version?: string | null): string {
  if (typeof version !== 'string') return '';
  return version.trim().replace(/^v/i, '');
}

function baseVersionFromHotPatch(version?: string | null): string {
  const clean = normalizeVersionToken(version);
  const match = clean.match(/^(\d+\.\d+\.\d+)-p\d+$/);
  return match ? match[1] : clean;
}

export function formatUiVersionLabel(
  uiVersion?: string | null,
  nativeVersion?: string | null,
  activeKind?: HotUpdateState['activeKind'],
): string {
  const cleanUi = normalizeVersionToken(uiVersion);
  const cleanNative = normalizeVersionToken(nativeVersion);
  const base = cleanNative || baseVersionFromHotPatch(cleanUi);
  if (activeKind === 'builtin') return base ? `v${base}` : '';
  const suffix = parseHotPatchSuffix(cleanUi);
  if (suffix) return base ? `v${base} · 补丁 ${suffix}` : `补丁 ${suffix}`;
  return cleanUi ? `v${cleanUi}` : (base ? `v${base}` : '');
}

export function formatTriggerVersionLabel(
  uiVersion?: string | null,
  nativeVersion?: string | null,
  activeKind?: HotUpdateState['activeKind'],
): string {
  const cleanUi = normalizeVersionToken(uiVersion);
  const cleanNative = normalizeVersionToken(nativeVersion);
  const suffix = activeKind !== 'builtin' ? parseHotPatchSuffix(cleanUi) : null;
  const base = cleanNative || baseVersionFromHotPatch(cleanUi);
  if (base && suffix) return `v${base}·${suffix}`;
  if (base) return `v${base}`;
  if (suffix) return suffix;
  return '';
}

export function parseHotUpdateChangelog(notes?: string | null): string[] {
  const raw = typeof notes === 'string' ? notes.trim() : '';
  if (!raw) return [];
  const stripped = raw
    .replace(/^(?:v?\d+\.\d+\.\d+(?:-p\d+)?|补丁\s*P\d+)\s*[:：\-—]\s*/i, '')
    .trim();
  if (!stripped) return [];

  const cleanItem = (item: string) =>
    item
      .replace(/^[\s\-*•·▪▸▶]+/, '')
      .replace(/^(?:\d+[.、)）]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/, '')
      .replace(/[；;]+$/, '')
      .trim();

  if (/\r?\n/.test(stripped)) {
    return stripped.split(/\r?\n/).map(cleanItem).filter(Boolean);
  }
  if (/[①②③④⑤⑥⑦⑧⑨⑩]/.test(stripped)) {
    return stripped.split(/(?=[①②③④⑤⑥⑦⑧⑨⑩])/).map(cleanItem).filter(Boolean);
  }
  if (/[；;]/.test(stripped)) {
    return stripped.split(/[；;]+/).map(cleanItem).filter(Boolean);
  }
  return [cleanItem(stripped)].filter(Boolean);
}

export function formatHotUpdateError(error?: string | null): string | null {
  const raw = typeof error === 'string' ? error.trim() : '';
  if (!raw) return null;

  const category = classifyNetworkError(raw);
  if (category === 'refused') {
    return `连接被拒绝（常见原因：代理/加速器关闭后系统代理未关闭，或网络拦截）。请关闭系统代理后重试（${raw}）`;
  }
  if (category === 'timeout') {
    return `连接或下载超时，当前网络波动较大，请稍后重试（${raw}）`;
  }
  if (category === 'reset') {
    return `网络连接被中途重置，请稍后点击重试（${raw}）`;
  }
  if (category === 'dns') {
    return `域名解析失败，请检查网络连接或 DNS 设置后重试（${raw}）`;
  }
  if (category === 'offline') {
    return `当前网络未连接或刚发生切换，请检查网络后重试（${raw}）`;
  }
  if (category === 'tls') {
    return `安全连接校验失败，请检查系统时间或网络代理设置（${raw}）`;
  }
  if (/SHA-256 mismatch|size or SHA-256/i.test(raw)) {
    return `补丁包校验未通过（可能下载中断），请重新点击更新（${raw}）`;
  }
  if (/ENOSPC|No space left|存储空间不足/i.test(raw)) {
    return '手机存储空间不足，请清理空间后重试';
  }
  if (/\bHTTP\s*5\d{2}\b/i.test(raw)) {
    return `更新服务器暂时异常，请稍后重试（${raw}）`;
  }
  if (/\bHTTP\s*429\b/i.test(raw)) {
    return `检查更新过于频繁，请稍后重试（${raw}）`;
  }
  if (/\bHTTP\s*4\d{2}\b/i.test(raw)) {
    return `更新请求异常，请稍后重试（${raw}）`;
  }
  return raw;
}

export function formatMirrorChyanExpiry(
  expiredAt?: number | null,
  nowMs: number = Date.now(),
): { label: string; isExpired: boolean } | null {
  if (typeof expiredAt !== 'number' || !Number.isFinite(expiredAt) || expiredAt <= 0) {
    return null;
  }
  const ms = expiredAt < 1e11 ? expiredAt * 1000 : expiredAt;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const formatted = `${year}-${month}-${day}`;
  const currentMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const isExpired = ms <= currentMs;
  return {
    label: isExpired ? `已过期 (${formatted})` : `到期：${formatted}`,
    isExpired,
  };
}

export function formatMirrorChyanBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isMirrorChyanCdkError(errorCode?: number | null): boolean {
  if (typeof errorCode !== 'number' || !Number.isInteger(errorCode)) return false;
  return (errorCode >= 7001 && errorCode <= 7005) || errorCode === 8009;
}

export function shouldShowMirrorChyanFallbackHint(mc?: MirrorChyanState | null): boolean {
  return Boolean(mc?.configured && mc.hasUpdate && !mc.canDownload);
}
