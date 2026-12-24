import { memo, useState } from 'react';
import { resolveOperatorAvatars, type OperatorTier } from '../../data/prtsAvatars';

export interface OperatorAvatarProps {
  name: string;
  tier?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  badgeText?: string;
  highlightColor?: string;
  showName?: boolean;
  showTier?: boolean;
  eager?: boolean;
  className?: string;
}

function Portrait({ name, urls, tier, showTier, eager }: { name: string; urls: string[]; tier?: string; showTier: boolean; eager: boolean }) {
  const key = urls.join('|');
  const [fail, setFail] = useState({ key, n: 0 });
  const n = fail.key === key ? fail.n : 0;
  return (
    <span className="face-pic" data-tier={tier}>
      {urls[n] ? (
        <img src={urls[n]} alt="" width={144} height={144} loading={eager ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer" onError={() => setFail({ key, n: n + 1 })} />
      ) : <b>{name.slice(0, 2)}</b>}
      {showTier && tier && <small>{tier}</small>}
    </span>
  );
}

const uniq = (list: (string | null | undefined)[]) => [...new Set(list.filter((u): u is string => Boolean(u)))];

/** 干员头像：方切、底边一道等阶色。「A/B」二选一时并排两张。 */
export const OperatorAvatar = memo(function OperatorAvatar({ name, tier, size = 'md', showName = true, showTier = true, eager = false, className = '' }: OperatorAvatarProps) {
  const list = resolveOperatorAvatars(name).slice(0, 2);
  const faces: { cleanName: string; avatarUrl?: string | null; remoteAvatarUrl?: string | null; canonicalTier?: OperatorTier }[] = list.length ? list : [{ cleanName: name }];
  return (
    <span className={`face is-${size} ${className}`} role={showName ? undefined : 'img'} aria-label={showName ? undefined : name} title={showName ? undefined : name}>
      <span className="face-row">
        {faces.map(f => <Portrait key={f.cleanName} name={f.cleanName} urls={uniq([f.avatarUrl, f.remoteAvatarUrl])} tier={f.canonicalTier || tier} showTier={showTier} eager={eager} />)}
      </span>
      {showName && <span className="face-name">{name}</span>}
    </span>
  );
});

/** 本站页面里用的无名小头像。 */
export function Face({ name, tier, size = 'sm', eager }: { name: string; tier?: string; size?: OperatorAvatarProps['size']; eager?: boolean }) {
  return <OperatorAvatar name={name} tier={tier} size={size} showName={false} showTier={false} eager={eager} />;
}
