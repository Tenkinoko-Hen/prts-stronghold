import type { MouseEvent, ReactNode } from 'react';
import type { MetaCompGuide } from '../../data/strongholdData';
import { castList, pactTags } from '../comp';
import { Emblem } from './Emblem';
import { Face } from './OperatorAvatar';

export const Peg = ({ className = '' }: { className?: string }) => (
  <svg className={`peg ${className}`} viewBox="0 0 68 12" fill="currentColor" aria-hidden="true"><rect y="1" width="23" height="10" rx="5" /><circle cx="34" cy="6" r="5" /><rect x="45" y="1" width="23" height="10" rx="5" /></svg>
);

/** 站内链接：普通点击走前端路由，中键、Ctrl 点击仍按浏览器默认打开。 */
export function Go({ to, go, className, children, onHover, ...rest }: { to: string; go(path: string): void; className?: string; children: ReactNode; onHover?(): void; 'aria-current'?: 'page'; 'aria-label'?: string }) {
  const click = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(to);
  };
  return <a href={to} className={className} onClick={click} onPointerEnter={onHover} onFocus={onHover} {...rest}>{children}</a>;
}

export function Pacts({ comp, limit = 4 }: { comp: MetaCompGuide; limit?: number }) {
  return <ul className="pacts">{pactTags(comp, limit).map(p => <li key={p.raw} className={p.required ? 'is-req' : undefined}><Emblem name={p.name} size={16} />{p.count && <b>{p.count}</b>}{p.name}</li>)}</ul>;
}

export function Lineup({ comp, limit = 7 }: { comp: MetaCompGuide; limit?: number }) {
  const cast = castList(comp, limit);
  return <div className="lineup" role="img" aria-label={`成型阵容：${cast.map(c => c.name).join('、')}`}>{cast.map(c => <Face key={c.name} name={c.name} tier={c.tier} />)}</div>;
}
