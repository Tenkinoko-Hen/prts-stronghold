import { useEffect, useState, type CSSProperties } from 'react';
import { artSet, CAST, type CastMember } from '../cast';
import { Emblem } from './Emblem';

const sizes = '(max-width: 720px) 150px, 460px';

function Player({ m, out, pencils, onToggle }: { m: CastMember; out: boolean; pencils: boolean; onToggle(name: string): void }) {
  return (
    <button type="button" className="player" aria-pressed={out} aria-label={`禁用${m.name}`} onClick={() => onToggle(m.name)} style={{ '--c': m.color, '--fx': m.face[0], '--fy': m.face[1] } as CSSProperties}>
      <span className="player-art">
        {(pencils || out) && <img className="line" srcSet={artSet('line', m.slug)} src={`/art/line/${m.slug}-720.webp`} sizes={sizes} alt="" width={1024} height={1536} decoding="async" />}
        <span className="cel"><img srcSet={artSet('cel', m.slug)} src={`/art/cel/${m.slug}-720.webp`} sizes={sizes} alt="" width={1024} height={1536} decoding="async" fetchPriority={m.slug === 'yan' ? 'high' : undefined} /></span>
      </span>
      <span className="player-name">{m.name}</span>
      <Emblem name={m.name} size={34} className="player-mark" />
      <span className="stamp" aria-hidden="true">已禁</span>
    </button>
  );
}

/** 选角：点谁谁下场，成片变回铅笔原画。 */
export function Cast({ banned, onToggle }: { banned: readonly string[]; onToggle(name: string): void }) {
  // 线稿等首屏稳定后再取，第一次点击时不用等
  const [pencils, setPencils] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setPencils(true), 1200);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="cast" role="group" aria-label="核心盟约禁选">
      {CAST.map(m => <Player key={m.name} m={m} out={banned.includes(m.name)} pencils={pencils} onToggle={onToggle} />)}
    </div>
  );
}
