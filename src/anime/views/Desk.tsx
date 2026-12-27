import '../css/bones-desk.css';
import '../css/board25d.css';
import '../css/desk.css';
import { WebLineupEditor } from '../../plaza/WebLineupEditor';
import { kv, kvSet } from '../cast';
import type { PlazaStore } from '../usePlaza';

/** 编辑器要拖站位、对照演员表，窄屏上做不好；手机上给出能做的事。 */
function OnPhone({ s }: { s: PlazaStore }) {
  return (
    <div className="desk-small">
      <img src={kv('yan', 960)} srcSet={kvSet('yan')} sizes="100vw" alt="" width={960} height={640} />
      <p>配阵需要更宽的屏幕：左边排阶段，右边挑干员，还要拖动站位。用电脑打开这一页就能开始。</p>
      <p>手机上可以先导入别人的分享码，存下来的阵容都在这里。</p>
      <button type="button" className="btn" onClick={() => s.setImportOpen(true)}>导入分享码</button>
      {s.savedLocalLineups.length > 0 && <ul>{s.savedLocalLineups.map(l => <li key={l.id}><button type="button" onClick={() => s.handleSelectComp(`workshop-${l.id}`)}>{l.title || '未命名阵容'}</button></li>)}</ul>}
    </div>
  );
}

export default function Desk({ s }: { s: PlazaStore }) {
  return (
    <div className="desk">
      <header className="desk-head"><h1 data-view-heading tabIndex={-1}>配一套阵容</h1><p>草稿自动存在这台设备上</p></header>
      {!s.isDesktopViewport ? <OnPhone s={s} /> : !s.seasonCatalog ? <div className="loading" role="status">正在铺开稿纸</div> : (
        <WebLineupEditor
          visible={s.route.view === 'workshop'}
          savedLineups={s.savedLocalLineups}
          onSavedLineupsChange={s.setSavedLocalLineups}
          onGoToComp={s.handleSelectComp}
          onOpenImage={s.handleOpenLightboxImage}
          editRequest={s.effectiveWorkshopEditReq}
          onEditRequestHandled={s.consumeWorkshopEditRequest}
          plazaComps={s.plazaGuides}
          plazaSession={s.plazaSession}
          onRequireAuth={s.handleRequireAuth}
          onPlazaCompPublished={s.handlePlazaCompPublished}
          onPlazaCompDeleted={s.handlePlazaCompDeleted}
        />
      )}
    </div>
  );
}
