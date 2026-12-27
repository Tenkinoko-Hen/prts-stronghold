import '../css/bones-board.css';
import '../css/board.css';
import { PlazaBoardView } from '../../plaza/PlazaBoardView';
import type { PlazaStore } from '../usePlaza';

export default function Board({ s }: { s: PlazaStore }) {
  return (
    <div className="letters">
      <header className="letters-head">
        <h1 data-view-heading tabIndex={-1}>留言</h1>
        <p>聊心得、提建议、报问题都写在这里。选「仅站长可见」会直接送到站长的工单箱。</p>
      </header>
      <PlazaBoardView privateEntry={s.route.view === 'board' && s.route.privateEntry} plazaSession={s.plazaSession} activeTheme="endfield" onRequireAuth={s.handleRequireAuth} onOpenImage={s.handleOpenLightboxImage} onNotify={s.notify} />
    </div>
  );
}
