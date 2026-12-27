import { ALL_CORE_COVENANT_NAMES, type MetaCompGuide } from '../data/strongholdData';
import { isOfficialPlazaComp, OFFICIAL_AUTHOR_RE } from '../components/guidePresentation';
import { getRecommendedPaceForRound } from '../utils/tacticalLogic';

export interface PactTag { raw: string; count: string; name: string; qual: string; core: boolean; required: boolean }

/** 「6炎（刚需）」→ 人数、名字、备注。 */
export function pactTag(raw: string): PactTag {
  const m = /^(\d+)?\s*([^（(]+?)(?:[（(]([^）)]+)[）)])?$/.exec(raw.trim());
  const name = (m?.[2] ?? raw).trim();
  const qual = (m?.[3] ?? '').trim();
  return { raw, count: m?.[1] ?? '', name, qual, core: ALL_CORE_COVENANT_NAMES.some(c => name.includes(c)), required: /刚需|核心|必选/.test(qual) };
}

export const pactTags = (comp: MetaCompGuide, limit = 4) =>
  (comp.cardCovenants?.length ? comp.cardCovenants : comp.covenants).slice(0, limit).map(pactTag);

/** 阵容成型阶段的出场干员。 */
export function castList(comp: MetaCompGuide, limit = 7): { name: string; tier?: string }[] {
  const phase = getRecommendedPaceForRound(comp, 15).activePhaseName;
  const ops = (comp.phases.find(p => p.phaseName === phase) ?? comp.phases.at(-1))?.fieldOperators ?? [];
  const seen = new Set<string>();
  return ops.filter(o => !seen.has(o.name) && seen.add(o.name)).slice(0, limit).map(o => ({ name: o.name, tier: o.tier }));
}

export function byline(comp: MetaCompGuide): string {
  if (isOfficialPlazaComp(comp)) return '官方';
  const nick = comp.authorNickname?.trim();
  if (nick && !(comp.sourceKind === 'builtin' && OFFICIAL_AUTHOR_RE.test(nick))) return nick;
  return comp.id.startsWith('workshop-') ? '本机' : '内置';
}
