import { hintView } from './lazyViews';
import { Go, Peg } from './ui/bits';
import type { PlazaStore } from './usePlaza';
import { SPONSOR_TIER_TABLE } from '../plaza/plazaSponsors';

/** 片尾：首页放完整的工作人员与鸣谢表，其他页只留最后几行。 */
export function Credits({ s, full, onStage }: { s: PlazaStore; full: boolean; onStage(): void }) {
  return (
    <footer className="credits" data-full={full}>
      {full && (
        <>
          <h2>片尾</h2>
          <dl className="staff">
            <div><dt>原作 · 数据 · 客户端</dt><dd>青逝痕 Tenkinoko</dd></div>
            {SPONSOR_TIER_TABLE.map(t => {
              const names = s.sponsors.filter(x => x.tier === t.id);
              return names.length > 0 && <div key={t.id}><dt>{t.label}</dt><dd>{names.map(n => <span key={n.id} title={n.tooltip}>{n.name}</span>)}</dd></div>;
            })}
          </dl>
          <p className="credits-go"><a className="btn is-yel" href="https://afdian.com/a/PRTS325" target="_blank" rel="noopener noreferrer">在爱发电支持原作者</a></p>
        </>
      )}
      <div className="credits-end">
        <Peg />
        <p>青逝痕 Tenkinoko 制作，仅作玩家战术交流工具，非鹰角网络官方站点。<br />游戏素材版权归鹰角网络所有，十位盟约角色为本站原创插画。</p>
        <p className="credits-links">
          <a href="https://github.com/Tenkinoko-Hen/prts-stronghold" target="_blank" rel="noopener noreferrer">开源仓库</a>
          <Go to="/docs" go={s.navigate} onHover={() => hintView('docs')}>使用手册</Go>
          <button type="button" onClick={s.announcements.button.onClick}>站点公告</button>
          <button type="button" onClick={onStage}>显示设置</button>
          <a href="https://linux.do/" target="_blank" rel="noopener noreferrer">LINUX DO</a>
          {s.siteVisits !== undefined && <span>访问 {s.siteVisits.toLocaleString('zh-CN')} 次</span>}
        </p>
      </div>
    </footer>
  );
}
