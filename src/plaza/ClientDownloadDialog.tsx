// 青逝痕 Tenkinoko 制作
import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CloudDownload,
  Copy,
  ExternalLink,
  Info,
  Monitor,
  Radio,
  Rocket,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { copyTextWithFallback } from '../shared/clipboard';

export const QUARK_DOWNLOAD_URL = 'https://pan.quark.cn/s/ef6c74639c03';
export const GITHUB_RELEASE_URL = 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest';
export const OFFICIAL_QQ_GROUP = '1042680905';

export function ClientDownloadDialog({
  open,
  onClose,
  onCopied,
}: {
  open: boolean;
  onClose(): void;
  onCopied?(msg: string): void;
}) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedQq, setCopiedQq] = useState(false);
  const urlTimerRef = useRef<number | null>(null);
  const qqTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (urlTimerRef.current !== null) window.clearTimeout(urlTimerRef.current);
    if (qqTimerRef.current !== null) window.clearTimeout(qqTimerRef.current);
  }, []);

  if (!open) return null;

  const mirrorPlaza = PRODUCT_BRAND.mirrorchyanPlaza;

  const handleCopyUrl = async () => {
    const ok = await copyTextWithFallback(QUARK_DOWNLOAD_URL);
    if (ok) {
      setCopiedUrl(true);
      onCopied?.('已复制夸克网盘下载地址');
      if (urlTimerRef.current !== null) window.clearTimeout(urlTimerRef.current);
      urlTimerRef.current = window.setTimeout(() => {
        urlTimerRef.current = null;
        setCopiedUrl(false);
      }, 1600);
    } else {
      onCopied?.('复制失败，请手动选中夸克网盘链接复制');
    }
  };

  const handleCopyQq = async () => {
    const ok = await copyTextWithFallback(OFFICIAL_QQ_GROUP);
    if (ok) {
      setCopiedQq(true);
      onCopied?.(`已复制官方 QQ 群号：${OFFICIAL_QQ_GROUP}`);
      if (qqTimerRef.current !== null) window.clearTimeout(qqTimerRef.current);
      qqTimerRef.current = window.setTimeout(() => {
        qqTimerRef.current = null;
        setCopiedQq(false);
      }, 1600);
    } else {
      onCopied?.(`复制失败，请手动输入群号：${OFFICIAL_QQ_GROUP}`);
    }
  };

  return (
    <DesktopDialog
      title="获取 PRTS Stronghold 客户端"
      onClose={onClose}
      dialogClassName="wp-flex-dialog wp-dl-dialog-shell"
      contentClassName="wp-dl-dialog-content"
    >
      <div className="wp-dl-modal">
        <div className="wp-dl-scroll">
        <div className="wp-dl-notice" role="note">
          <div className="wp-dl-notice-head">
            <Info size={16} />
            <strong>v3.0.1 底层重构与 v3.0.0 停止后续热更说明</strong>
          </div>
          <p>
            当前 <code>v3.0.0</code> 已收到的补丁为其<strong>最后一版热更新</strong>，后续所有热更与新功能将<strong>仅向 v3.0.1 及以上版本推送</strong>；同时 <strong>PC 端 HUD 自适应缩高零遮挡穿透、26/26 盟约 OCR 与 USB 隧道，以及安卓 VPN 防卡死防断连大退、平板无线副屏主机与悬浮窗首点弹键盘</strong>均须安装 <strong>v3.0.1</strong> 方可生效（覆盖安装保留全部数据，亦可从 <a href={GITHUB_RELEASE_URL} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>GitHub Releases</a> 直下）。
          </p>
        </div>

        <div className={mirrorPlaza ? 'wp-dl-channels has-mirror' : 'wp-dl-channels'}>
          <article className="wp-dl-channel-card is-quark">
            <div className="wp-dl-channel-head">
              <span className="wp-dl-channel-tag">渠道 01 · 夸克网盘</span>
              <strong>免登录直下全平台安装包</strong>
            </div>
            <p className="wp-dl-channel-desc">
              内含 Windows 完整版、Stronghold Lite 与 Android 安装包。
            </p>
            <div className="wp-dl-code-box">
              <code>{QUARK_DOWNLOAD_URL}</code>
            </div>
            <div className="wp-dl-channel-actions">
              <a
                className="wp-endfield-btn wp-dl-go"
                href={QUARK_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <CloudDownload size={14} />
                <span>前往夸克网盘</span>
                <ExternalLink size={13} />
              </a>
              <button type="button" className="d-button d-small" onClick={() => void handleCopyUrl()}>
                {copiedUrl ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedUrl ? '已复制' : '复制链接'}</span>
              </button>
            </div>
          </article>

          <article className="wp-dl-channel-card is-qq">
            <div className="wp-dl-channel-head">
              <span className="wp-dl-channel-tag">渠道 02 · 官方 QQ 群</span>
              <strong>群文件同步最新版与实战交流</strong>
            </div>
            <div className="wp-dl-qq-plate" aria-label={`官方 QQ 群号 ${OFFICIAL_QQ_GROUP}`}>
              <small>官方 QQ 群号</small>
              <strong>{OFFICIAL_QQ_GROUP}</strong>
            </div>
            <p className="wp-dl-channel-desc">
              群文件同步最新版安装包、更新说明与序列 I 阵容交流。
            </p>
            <div className="wp-dl-channel-actions">
              <button
                type="button"
                className="wp-cyan-btn"
                onClick={() => void handleCopyQq()}
              >
                {copiedQq ? <Check size={14} /> : <Users size={14} />}
                <span>{copiedQq ? '已复制群号' : `复制 QQ 群号 ${OFFICIAL_QQ_GROUP}`}</span>
              </button>
            </div>
          </article>

          {mirrorPlaza && (
            <article className="wp-dl-channel-card is-mirror">
              <div className="wp-dl-channel-head">
                <span className="wp-dl-channel-tag">渠道 03 · Mirror酱</span>
                <strong>CDK 高速直连与自动更新</strong>
              </div>
              <p className="wp-dl-channel-desc">
                支持客户端内填入 CDK 享国内 CDN 高速直连与 SHA-256 自动校验，零成本回退 GitHub / 夸克。
              </p>
              <div className="wp-dl-channel-actions">
                <a
                  className="wp-endfield-btn wp-dl-go"
                  href={mirrorPlaza.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Rocket size={14} />
                  <span>前往 Mirror酱</span>
                  <ExternalLink size={13} />
                </a>
              </div>
            </article>
          )}
        </div>

        <div className="wp-dl-matrix">
          <article className="wp-dl-platform">
            <div className="wp-dl-platform-head">
              <span className="wp-dl-icon is-gold"><Monitor size={17} /></span>
              <div>
                <strong>Windows 完整版 (PRTS Stronghold)</strong>
                <small>全功能桌面战术终端</small>
              </div>
            </div>
            <ul>
              <li><ShieldCheck size={13} />开局自动识图读 Ban，支持全套跟打与配阵</li>
              <li><Radio size={13} />实时四席战报与牌库概率、置顶穿透悬浮窗（HUD）</li>
              <li><Check size={13} />MuMu 模拟器右侧战术抽屉，单屏无遮挡跟打</li>
            </ul>
          </article>

          <article className="wp-dl-platform">
            <div className="wp-dl-platform-head">
              <span className="wp-dl-icon is-cyan"><Radio size={17} /></span>
              <div>
                <strong>Windows 纯净版 (Stronghold Lite)</strong>
                <small>极简战报计数与概率监测</small>
              </div>
            </div>
            <ul>
              <li><Check size={13} />极简纯战报 + 牌库抽卡概率监测</li>
              <li><Check size={13} />置顶穿透微缩 HUD 与 MuMu 极简窄条贴边</li>
              <li><Check size={13} />独立签名发布，剥离攻略与禁选识别，保留全量实时战报与无线副屏</li>
            </ul>
          </article>

          <article className="wp-dl-platform">
            <div className="wp-dl-platform-head">
              <span className="wp-dl-icon is-emerald"><Smartphone size={17} /></span>
              <div>
                <strong>Android 随行副屏端</strong>
                <small>同局域网扫码配对连接</small>
              </div>
            </div>
            <ul>
              <li><Check size={13} />配对电脑完整版化身横屏无线副屏，同步战报相册</li>
              <li><Check size={13} />实时同步回合跟打指令、站位参考与战报记录</li>
              <li><Check size={13} />全端互通 <code>PRTS#</code> 13 字云端短码</li>
            </ul>
          </article>
        </div>
        </div>

        <div className="wp-dl-actions">
          <button type="button" className="d-button" onClick={onClose}>关闭窗口</button>
        </div>
      </div>
    </DesktopDialog>
  );
}
