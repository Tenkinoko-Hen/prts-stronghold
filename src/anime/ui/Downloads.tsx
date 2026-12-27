import { useState } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { GITHUB_ANDROID_RELEASE_URL, GITHUB_RELEASE_URL, MIRROR_DOWNLOAD_URL, OFFICIAL_QQ_GROUP, QUARK_DOWNLOAD_URL } from '../../plaza/downloadChannels';
import { copyTextWithFallback } from '../../shared/clipboard';
import { DesktopDialog } from './Dialog';

const LINKS = [
  ['Mirror酱', '国内高速，需要 CDK', MIRROR_DOWNLOAD_URL],
  ['夸克网盘', '免费免登录，含全部安装包', QUARK_DOWNLOAD_URL],
  ['GitHub · Windows', 'v3.25.1，附更新日志与校验值', GITHUB_RELEASE_URL],
  ['GitHub · Android', 'v3.25.0，附更新日志与校验值', GITHUB_ANDROID_RELEASE_URL],
] as const;

export function DownloadList({ onCopied }: { onCopied(msg: string): void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const ok = await copyTextWithFallback(OFFICIAL_QQ_GROUP);
    onCopied(ok ? `已复制 QQ 群号 ${OFFICIAL_QQ_GROUP}` : `复制失败，请手动输入群号 ${OFFICIAL_QQ_GROUP}`);
    if (ok) { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }
  };
  return (
    <ul className="dl">
      {LINKS.map(([name, note, url]) => <li key={name}><a href={url} target="_blank" rel="noopener noreferrer"><b>{name}</b><span>{note}</span><ArrowUpRight size={18} aria-hidden="true" /></a></li>)}
      <li><button type="button" onClick={() => void copy()}><b>QQ 群 {OFFICIAL_QQ_GROUP}</b><span>{copied ? '群号已复制' : '群文件下载，也能提问'}</span>{copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}</button></li>
    </ul>
  );
}

function UpgradeNotes() {
  return (
    <div className="notes">
      <p><b>安卓换签：</b>v3.25.0 更换了正式签名证书。使用 v3.2.5 及更早版本的用户，请<strong>先在应用内导出重要战报或截图留存，确认已保存到应用外，再卸载旧版并安装 v3.25.0</strong>。长图和文档无法恢复应用内全部记录。后续同签名版本可直接覆盖安装。</p>
      <p><b>Windows：</b>v3.25.1 修复了 Mirror酱 下载时的 302 跳转异常。退出程序后，在原目录替换旧 EXE，保留 PRTS-Data 文件夹即可沿用战报与收藏。新版填入 CDK 可一键高速更新，避免重复消耗下载次数。</p>
    </div>
  );
}

export function DownloadDialog({ onClose, onCopied }: { onClose(): void; onCopied(msg: string): void }) {
  return (
    <DesktopDialog title="下载客户端" onClose={onClose} dialogClassName="is-wide">
      <p className="lead">Windows 选 Win64.exe，Android 选 Android.apk。两端都有完整版和 Lite 纯净版。</p>
      <DownloadList onCopied={onCopied} />
      <h2>升级须知</h2>
      <UpgradeNotes />
      <h2>三个版本</h2>
      <dl className="editions">
        <div><dt>Windows 完整版</dt><dd>开局自动识图读禁选，支持全套跟打与配阵；实时四席战报、牌库概率和置顶穿透悬浮窗；MuMu 模拟器右侧战术抽屉。</dd></div>
        <div><dt>Windows Lite 纯净版</dt><dd>只有战报和牌库概率，附微缩悬浮窗与 MuMu 窄条贴边。独立签名发布，不含攻略与禁选识别，保留无线网页副屏。</dd></div>
        <div><dt>Android 完整版与 Lite</dt><dd>免 Root，可同机共存。两版都有实时战报、当局牌库和商店描框，完整版还能导入阵容短码看跟打指令与站位；开启无线网页副屏后，另一台设备可扫码看战况。</dd></div>
      </dl>
    </DesktopDialog>
  );
}
