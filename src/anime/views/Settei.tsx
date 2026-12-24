import '../css/bones-settei.css';
import '../css/board25d.css';
import '../css/settei.css';
import { PactEncyclopediaHub } from '../../components/PactEncyclopediaHub';
import type { PlazaStore } from '../usePlaza';

const noop = () => {};

export default function Settei({ s }: { s: PlazaStore }) {
  return (
    <div className="settei">
      <header className="settei-head"><h1 data-view-heading tabIndex={-1}>图鉴设定集</h1><p>干员、盟约、装备、策略家与首领的全部资料</p></header>
      <PactEncyclopediaHub visible={s.route.view === 'wiki'} activeTab={s.wikiTab} onChangeTab={s.handleWikiTabChange} selectedCompId="" onSelectCompId={noop} bannedCovenants={s.banState.bannedCovenants} selectedMapId={s.wikiMapId} onSelectMapId={s.setWikiMapId} stageMode={s.wikiStageMode} onChangeStageMode={s.setWikiStageMode} selectedPlacement={s.wikiPlacement} onSelectPlacement={s.setWikiPlacement} onOpenImage={s.handleOpenLightboxImage} />
    </div>
  );
}
