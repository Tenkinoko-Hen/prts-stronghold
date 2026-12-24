import { useState } from 'react';
import { Search } from 'lucide-react';
import { normalizeBanOperatorName } from '../../utils/tacticalLogic';
import { applyFontScale, FONT_SCALES } from '../../shared/fontScale';
import { copyTextWithFallback } from '../../shared/clipboard';
import type { PlazaStore } from '../usePlaza';
import { DesktopDialog } from './Dialog';
import { Face } from './OperatorAvatar';
import { TIER_ROMAN } from '../cast';

export function BanOperatorsDialog({ s }: { s: PlazaStore }) {
  const banned = s.banState.bannedOperators;
  const scopes = [['all', `全部 ${s.plazaBanOperators.length}`], ['secondary', `纯附加 ${s.pureSecondaryOpCount}`], ['banned', `已禁 ${banned.length}`]] as const;
  return (
    <DesktopDialog title="禁用干员" onClose={() => s.setOpBanModalOpen(false)} dialogClassName="is-wide is-tall">
      <div className="ban-tools">
        <label className="search"><Search size={17} aria-hidden="true" /><input type="search" value={s.opBanQuery} onChange={e => s.setOpBanQuery(e.target.value)} placeholder="干员名、拼音、俗称或所属盟约" aria-label="搜索干员" /></label>
        <div className="seg" role="group" aria-label="范围">{scopes.map(([id, label]) => <button key={id} type="button" aria-pressed={s.opBanScope === id} onClick={() => s.setOpBanScope(id)}>{label}</button>)}</div>
        {s.hasOpTierMeta && <div className="seg" role="group" aria-label="等阶">{[0, 1, 2, 3, 4, 5, 6].map(t => <button key={t} type="button" aria-pressed={s.opBanTier === t} onClick={() => s.setOpBanTier(t)}>{t ? TIER_ROMAN[t] : '全阶'}</button>)}</div>}
        {banned.length > 0 && <button type="button" className="link is-red" onClick={s.handleClearBannedOperators}>清空</button>}
      </div>
      <div className="ban-grid">
        {s.filteredModalBanOps.map(op => {
          const on = s.bannedOpNormSet.has(normalizeBanOperatorName(op.name));
          return (
            <button key={op.charId || op.name} type="button" className="ban-op" aria-pressed={on} onClick={() => s.handleToggleBanOperator(op.name)}>
              <Face name={op.name} tier={op.tier ? TIER_ROMAN[op.tier] : undefined} />
              <span><b>{op.name}</b><small>{op.bonds.slice(0, 2).join('、') || '外援'}</small></span>
            </button>
          );
        })}
        {!s.filteredModalBanOps.length && <p className="empty">{s.opBanScope === 'banned' ? '还没有禁用干员。切到「全部」搜索，点一下就能禁用。' : '没有符合条件的干员，换个名字或等阶试试。'}</p>}
      </div>
      <p className="fine">共收录 {s.plazaBanOperators.length} 名可禁的常规干员，2 名免禁特殊单位不在内。</p>
    </DesktopDialog>
  );
}

export function ImportDialog({ s }: { s: PlazaStore }) {
  const dup = s.shareDuplicateId;
  return (
    <DesktopDialog title="导入分享码" onClose={s.closeImportDialog}>
      <form onSubmit={e => { e.preventDefault(); void s.handleImportShareSubmit(); }}>
        <label className="field"><span>粘贴群里的 PRTS# 短码、PRTS1- 离线码，或导出的阵容 JSON。导入后存在本机，可以逐回合跟打。</span>
          <textarea className="mono" rows={6} value={s.shareText} onChange={e => { s.setShareText(e.target.value); s.setShareError(''); s.setShareDuplicateId(null); }} placeholder="PRTS#XXXXXXXX" />
        </label>
        {s.shareError && <p className={dup ? 'msg is-ok' : 'msg is-error'} role={dup ? 'status' : 'alert'}>{s.shareError}</p>}
        <div className="dialog-actions">
          {dup && <button type="button" className="btn" onClick={() => { s.closeImportDialog(); s.navigate(`/comp/${encodeURIComponent(dup)}`); }}>打开这套阵容</button>}
          <button type="submit" className={dup ? 'btn is-line' : 'btn'} disabled={!s.shareText.trim() || s.shareBusy}>{s.shareBusy ? '导入中…' : '导入'}</button>
        </div>
      </form>
    </DesktopDialog>
  );
}

export function ShareDialog({ s }: { s: PlazaStore }) {
  const m = s.shareExportModal!;
  const again = async () => {
    if (await copyTextWithFallback(m.message)) { s.notify('已复制分享码'); s.closeShareExportModal(); } else s.handleSelectAllShareExport();
  };
  return (
    <DesktopDialog title="手动复制分享码" onClose={s.closeShareExportModal}>
      <p className="lead">浏览器没有允许自动复制。下面的内容已经选中，按 Ctrl+C（Mac 按 ⌘+C）或长按复制。</p>
      <textarea ref={s.shareExportTextareaRef} className="mono" readOnly value={m.message} aria-label="分享码" onClick={s.handleSelectAllShareExport} />
      {s.shareExportHint && <p className="msg is-ok" role="status">{s.shareExportHint}</p>}
      <div className="dialog-actions"><button type="button" className="btn" onClick={() => void again()}>再试一次复制</button></div>
    </DesktopDialog>
  );
}

export function readPaper(): 'day' | 'night' {
  return document.documentElement.dataset.paper === 'night' ? 'night' : 'day';
}

export function StageDialog({ s, onClose }: { s: PlazaStore; onClose(): void }) {
  const [paper, setPaper] = useState(readPaper);
  const pick = (p: 'day' | 'night') => {
    if (p === 'night') document.documentElement.dataset.paper = 'night';
    else delete document.documentElement.dataset.paper;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p === 'night' ? '#15171c' : '#ffffff');
    try { localStorage.setItem('ws-paper', p); } catch { /* 隐私模式下只在本次生效 */ }
    setPaper(p);
  };
  return (
    <DesktopDialog title="显示设置" onClose={onClose}>
      <div className="settings">
        <fieldset><legend>底色</legend><div className="seg"><button type="button" aria-pressed={paper === 'day'} onClick={() => pick('day')}>白纸</button><button type="button" aria-pressed={paper === 'night'} onClick={() => pick('night')}>夜间</button></div></fieldset>
        <fieldset><legend>字号</legend><div className="seg">{FONT_SCALES.map(f => <button key={f.id} type="button" aria-pressed={s.fontScale === f.id} onClick={() => s.setFontScale(applyFontScale(f.id))}>{f.label}</button>)}</div></fieldset>
        <fieldset><legend>动画</legend><div className="seg"><button type="button" aria-pressed={s.motionEnabled} onClick={() => s.setMotionEnabled(true)}>开</button><button type="button" aria-pressed={!s.motionEnabled} onClick={() => s.setMotionEnabled(false)}>关</button></div></fieldset>
      </div>
    </DesktopDialog>
  );
}
