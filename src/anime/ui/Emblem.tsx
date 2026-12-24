import { memo, type CSSProperties } from 'react';
import { getCovenantBondIconUrl } from '../../components/StrongholdSvgIcons';

export { COVENANT_BOND_SLUGS, getCovenantBondIconUrl } from '../../components/StrongholdSvgIcons';

/** 盟约徽记：原图是白色线稿，用蒙版取形，颜色跟随文字，纸面和墨底都能用。 */
export const Emblem = memo(function Emblem({ name, size = 18, className = '' }: { name: string; size?: number | string; className?: string }) {
  const url = getCovenantBondIconUrl(name);
  if (!url) return null;
  return <i className={`emblem ${className}`} aria-hidden="true" style={{ '--s': typeof size === 'number' ? `${size / 16}rem` : size, '--m': `url("${url}")` } as CSSProperties} />;
});

/** 与原组件同名同参，供沿用的编辑器、图鉴、周报使用。 */
export function CovenantEmblemSvg({ name, size, className }: { name: string; size?: number; className?: string; isBanned?: boolean }) {
  return <Emblem name={name} size={size} className={className} />;
}
