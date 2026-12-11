// 青逝痕 Tenkinoko 制作
import { ChevronRight, Compass, Download, Megaphone, Sparkles, Wrench, X } from 'lucide-react';
import { DesktopDialog } from '../desktop/DesktopDialog';
import closureChibiUrl from './assets/closure-chibi.webp';

export const PLAZA_ANNOUNCEMENT_ID = 'v325-formal-release-v1';
export const PLAZA_ANNOUNCEMENT_STORAGE_KEY = 'prts-plaza-notice-dismissed';

export function readAnnouncementDismissed(): boolean {
  try {
    return typeof localStorage !== 'undefined'
      && localStorage.getItem(PLAZA_ANNOUNCEMENT_STORAGE_KEY) === PLAZA_ANNOUNCEMENT_ID;
  } catch {
    return false;
  }
}

export function writeAnnouncementDismissed(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PLAZA_ANNOUNCEMENT_STORAGE_KEY, PLAZA_ANNOUNCEMENT_ID);
    }
  } catch {
    // ignore storage errors
  }
}

export function PlazaAnnouncementBar({
  isDesktopViewport,
  onOpenDetail,
  onOpenWorkshop,
  onDismiss,
}: {
  isDesktopViewport: boolean;
  onOpenDetail(): void;
  onOpenWorkshop(): void;
  onDismiss(): void;
}) {
  return (
    <section className="wp-notice-bar" role="region" aria-label="站点公告">
      <div className="wp-notice-bar-inner">
        <button
          type="button"
          className="wp-notice-lead"
          onClick={onOpenDetail}
          aria-label="查看完整版本公告"
        >
          <span className="wp-notice-dot" aria-hidden="true" />
          <span className="wp-notice-badge">
            <Megaphone size={12} aria-hidden="true" />
            <span>版本通告</span>
          </span>
          <span className="wp-notice-text">
            v3.2.5 全四端正式版已发布｜新增 Mirror酱原生加速更新、安卓自定义商店描框与智能避让，点击查看升级指引！
          </span>
        </button>

        <div className="wp-notice-actions">
          <button
            type="button"
            className="wp-notice-btn is-detail"
            onClick={onOpenDetail}
            aria-label="查看完整公告"
          >
            <span className="wp-notice-detail-full">查看完整公告</span>
            <span className="wp-notice-detail-short">详情</span>
            <ChevronRight size={12} className="wp-notice-detail-chev" aria-hidden="true" />
          </button>
          {isDesktopViewport && (
            <button type="button" className="wp-notice-btn is-primary" onClick={onOpenWorkshop}>
              <Wrench size={12} aria-hidden="true" />
              <span>去投稿阵容</span>
            </button>
          )}
          <button
            type="button"
            className="wp-notice-close"
            aria-label="收起站点公告"
            title="收起公告（可在页脚重新查看）"
            onClick={onDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}

export function PlazaAnnouncementDialog({
  open,
  isDesktopViewport,
  onClose,
  onOpenWorkshop,
  onOpenPlaza,
  onOpenDownload,
}: {
  open: boolean;
  isDesktopViewport: boolean;
  onClose(): void;
  onOpenWorkshop(): void;
  onOpenPlaza(): void;
  onOpenDownload(): void;
}) {
  if (!open) return null;

  return (
    <DesktopDialog
      title="PRTS 工程部公告 // v3.2.5 全四端正式版发布"
      onClose={onClose}
      dialogClassName="wp-flex-dialog wp-notice-dialog-shell"
      contentClassName="wp-notice-dialog-content"
    >
      <div className="wp-notice-dialog">
        <div className="wp-notice-dialog-scroll">
          <div className="wp-notice-hero">
            <div className="wp-notice-hero-text">
              <div className="wp-notice-hero-eyebrow">
                <Sparkles size={13} aria-hidden="true" />
                <span>RHODES ISLAND · v3.2.5 FORMAL RELEASE</span>
              </div>
              <h3>PRTS Stronghold v3.2.5 全四端正式版现已发布</h3>
              <p className="wp-notice-hero-sub">Windows / Android 完整版与纯净版同步上线 · 原生接入 Mirror酱高速更新通道</p>
            </div>
            <img
              src={closureChibiUrl}
              alt="全能的可露希尔 Q版立绘"
              className="wp-notice-mascot"
              decoding="async"
            />
          </div>

          <div className="wp-notice-letter">
            <p>
              <strong>【📢 正式发布】</strong> <code>PRTS Stronghold v3.2.5</code>（Windows / Android 完整版与 Lite 纯净版）现已在 <strong>Mirror酱、夸克网盘、GitHub Releases 与交流群文件</strong> 同步上线！<code>v3.0.1</code> 已停止后续热更，建议所有博士尽快升级至 <code>v3.2.5</code> 以获取全新底层能力与后续热更支持。
            </p>
            <p>
              <strong>【本次 v3.2.5 核心更新内容】</strong>
              <br />
              1. <strong>全四端原生接入 Mirror酱加速更新</strong>：支持在桌面端与安卓悬浮窗内填入 CDK（安卓悬浮窗新增一键粘贴）直接走 Mirror酱高速校验并更新整包；
              <br />
              2. <strong>安卓双端自定义商店描框与全场景稳定性重构</strong>：完整版与纯净版均补齐自定义商店描框目标库（支持自由选牌/装备/凑盟约、4 套预设及差 1 追金/精锐后停框）与顶栏一键开关；新增首页「运行权限与环境体检」，修复全分辨率描框、长阵容名顶栏防挤压、横竖屏切换稳定性及双排队友漏怪/2P 重连席位归因；
              <br />
              3. <strong>PC + 安卓智能避让与双/三排自适应</strong>：双端新增干员详情页与局末结算页左栏自动避让、双排/三排不补齐队友左框自适应对齐；PC 端升级启动异常两级自愈（高权限沙盒受阻自动切无沙盒模式保留硬件加速与商店描框），并修复终局轨迹采集与旧战报生涯回补。
            </p>
            <p>
              <strong>【网页广场同步升级】</strong> 下载面板升级四渠道等高直达卡片（新增 Mirror酱入口），「特别鸣谢」同步升级榜首工业荣誉铭牌并接入爱发电云端全自动同步，感谢各位博士的支持！
            </p>
          </div>

          <div className="wp-notice-tip" role="note">
            ✦ 升级指引：<strong>Windows 用户</strong>直接覆盖安装（或替换同目录 EXE）即可保留全部收藏阵容与历史战报；<strong>安卓 <code>v3.0.1</code> 老用户</strong>因本次 <code>v3.2.5</code> 更换正式签名证书，升级前请先在应用内导出/保存重要战报，<strong>卸载旧版后再安装 <code>v3.2.5</code></strong>。
          </div>
        </div>

        <div className="wp-notice-dialog-actions">
          <button type="button" className="d-button d-primary" onClick={onOpenDownload}>
            <Download size={14} aria-hidden="true" />
            <span>获取 v3.2.5 客户端安装包</span>
          </button>
          {isDesktopViewport && (
            <button type="button" className="d-button" onClick={onOpenWorkshop}>
              <Wrench size={14} aria-hidden="true" />
              <span>前往「在线配阵」投稿</span>
            </button>
          )}
          <button type="button" className="d-button" onClick={onOpenPlaza}>
            <Compass size={14} aria-hidden="true" />
            <span>去阵容广场逛逛</span>
          </button>
          <button type="button" className="d-text-button" onClick={onClose}>
            收到，关闭公告
          </button>
        </div>
      </div>
    </DesktopDialog>
  );
}
