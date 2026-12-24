// 十个核心盟约各由一位原创角色出演。face：立绘里头部中心的横向位置与头顶位置（相对画面宽、高）。
import { COVENANT_BOND_SLUGS } from './ui/Emblem';

export interface CastMember {
  name: string;
  slug: string;
  color: string;
  /** 立绘头部中心 x、头顶 y（0–1） */
  face: [number, number];
  /** 主视觉里脸部中心（object-position，%） */
  focus: [number, number];
}

const c = (name: string, color: string, face: [number, number], focus: [number, number]): CastMember =>
  ({ name, slug: COVENANT_BOND_SLUGS[name], color, face, focus });

export const CAST: readonly CastMember[] = [
  c('炎', '#ff6a3d', [0.525, 0.07], [42, 30]),
  c('萨尔贡', '#2ea6d9', [0.53, 0.12], [40, 26]),
  c('阿戈尔', '#8fe0d6', [0.6, 0.075], [34, 28]),
  c('叙拉古', '#ffb7a6', [0.49, 0.025], [36, 24]),
  c('卡西米尔', '#ffe04a', [0.45, 0.06], [38, 22]),
  c('维多利亚', '#c9b2ff', [0.495, 0.035], [36, 24]),
  c('谢拉格', '#7cc4f2', [0.5, 0.045], [38, 26]),
  c('乌萨斯', '#ff8d7a', [0.5, 0.03], [36, 26]),
  c('伊比利亚', '#5b7fd6', [0.49, 0.02], [38, 26]),
  c('莱塔尼亚', '#ffc3de', [0.4, 0.125], [38, 26]),
];
const BY_NAME = new Map(CAST.map(m => [m.name, m]));
export const castOf = (name: string) => BY_NAME.get(name);

/** 阵容的主演：人数最多的核心盟约；没有核心盟约时按 id 稳定取一位。 */
export function leadOf(comp: { id: string; covenants: string[] }): CastMember {
  let best: CastMember | undefined;
  let max = -1;
  for (const raw of comp.covenants) {
    const member = CAST.find(m => (m.name === '炎' ? /(^|[\s\d·/])炎/.test(raw) : raw.includes(m.name)));
    const n = Number(/\d+/.exec(raw)?.[0] ?? 1);
    if (member && n > max) { best = member; max = n; }
  }
  if (best) return best;
  let h = 0;
  for (const ch of comp.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CAST[h % CAST.length];
}

export const kv = (slug: string, w: 480 | 960 | 1536) => `/art/kv/${slug}-${w}.webp`;
export const kvSet = (slug: string) => `${kv(slug, 480)} 480w, ${kv(slug, 960)} 960w, ${kv(slug, 1536)} 1536w`;
export const artSet = (kind: 'cel' | 'line', slug: string) => [420, 720, 1024].map(w => `/art/${kind}/${slug}-${w}.webp ${w}w`).join(', ');

export const TIER_ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
