// 攻略文本整理：原样取自 src/plaza/WebCompDetailView.tsx（青逝痕 Tenkinoko 制作，MIT），那边没有导出。
import type { MetaCompGuide } from '../data/strongholdData';
import { getRecommendedPaceForRound } from '../utils/tacticalLogic';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { mentionedOperators, roundTierBadge } from '../mobile/guideContent';

export function normalizeOpKey(name: string): string {
  const resolved = resolveOperatorAvatars(name);
  return resolved[0]?.cleanName || name.replace(/["“”'‘’「」『』]/g, '').trim();
}

export function stripMarkdownBold(text: string): string {
  if (!text || !text.includes('**')) return text;
  return text.replace(/\*\*([^*\n]+?)\*\*/g, '$1').replace(/\*\*/g, '');
}

const CN_TIER_NUM = ['', '一', '二', '三', '四', '五', '六'];
const CN_COUNT_PATTERNS: Record<number, string> = {
  2: '(?:双|两|二|2)',
  3: '(?:三|3)',
  4: '(?:四|4)',
  5: '(?:五|5)',
  6: '(?:六|6)',
};

function normalizeTipTextKey(text: string): string {
  return text
    .replace(/\s+/g, '')
    .replace(/[：:]/g, ':')
    .replace(/[；;]/g, ';')
    .replace(/[，,]/g, ',')
    .replace(/[。．.]+$/g, '')
    .toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function segmentMentionsOp(segment: string, opName: string, opKey: string): boolean {
  if (!segment) return false;
  if (segment.includes(opName)) return true;
  if (opKey && segment.includes(opKey)) return true;
  const mentioned = mentionedOperators(segment);
  return mentioned.some(name => name === opName || (Boolean(opKey) && normalizeOpKey(name) === opKey));
}

function segmentCoversEquips(segment: string, equipCounts: Map<string, number>): boolean {
  const cleanSeg = segment.replace(/[【】[\]（）()「」『』\s]/g, '');
  for (const [eq, needed] of equipCounts) {
    const cleanEq = eq.replace(/[【】[\]（）()「」『』\s]/g, '');
    if (!cleanEq) continue;
    const hits = countOccurrences(cleanSeg, cleanEq);
    if (hits >= needed) continue;
    if (needed > 1 && hits >= 1) {
      const cntPat = CN_COUNT_PATTERNS[needed] ?? String(needed);
      const escEq = escapeRegExp(cleanEq);
      const multiRe = new RegExp(`(?:${cntPat}[件把个张套]?${escEq}|${escEq}[×xX\\*]${needed})`);
      if (multiRe.test(cleanSeg)) continue;
    }
    return false;
  }
  return true;
}

function extractOperatorSegments(summaryBody: string, knownOps: readonly { name: string; key: string }[]): Map<string, string> {
  const result = new Map<string, string>();
  const majorClauses = summaryBody.split(/[；;。\n]+/).map(s => s.trim()).filter(Boolean);
  for (const clause of majorClauses) {
    const matchedInClause = knownOps.filter(op => segmentMentionsOp(clause, op.name, op.key));
    if (matchedInClause.length <= 1) {
      for (const op of matchedInClause) {
        const prev = result.get(op.key) ?? '';
        result.set(op.key, prev ? `${prev}；${clause}` : clause);
      }
      continue;
    }
    const subClauses = clause.split(/[，,、]+/).map(s => s.trim()).filter(Boolean);
    let activeOpKey = '';
    for (const sub of subClauses) {
      const matchedInSub = knownOps.filter(op => segmentMentionsOp(sub, op.name, op.key));
      if (matchedInSub.length === 1) {
        activeOpKey = matchedInSub[0].key;
        const prev = result.get(activeOpKey) ?? '';
        result.set(activeOpKey, prev ? `${prev}、${sub}` : sub);
      } else if (matchedInSub.length > 1) {
        activeOpKey = '';
        for (const op of matchedInSub) {
          const prev = result.get(op.key) ?? '';
          result.set(op.key, prev ? `${prev}、${sub}` : sub);
        }
      } else if (activeOpKey) {
        const prev = result.get(activeOpKey) ?? '';
        result.set(activeOpKey, prev ? `${prev}、${sub}` : sub);
      }
    }
  }
  return result;
}

export function deduplicateEquipmentTips(
  rawTips: readonly string[],
  phaseNames: readonly string[],
  knownStageOpNames: readonly string[],
  alreadyShownSummaries: readonly string[],
): string[] {
  const cleanedLines: string[] = [];
  const seenExact = new Set<string>(
    alreadyShownSummaries.map(s => normalizeTipTextKey(s)).filter(Boolean),
  );
  for (const raw of rawTips) {
    const line = stripMarkdownBold(raw).trim();
    if (!line) continue;
    const key = normalizeTipTextKey(line);
    if (seenExact.has(key)) continue;
    seenExact.add(key);
    cleanedLines.push(line);
  }

  const sortedPhaseNames = [...new Set(phaseNames.map(p => p.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);

  interface ParsedTip {
    line: string;
    kind: 'per-op' | 'stage-summary' | 'general';
    stage?: string;
    opName?: string;
    opKey?: string;
    equipCounts?: Map<string, number>;
    summaryBody?: string;
  }

  const parsed: ParsedTip[] = cleanedLines.map(line => {
    for (const phase of sortedPhaseNames) {
      const perOpRe = new RegExp(`^${escapeRegExp(phase)}\\s*·\\s*([^：:]+?)\\s*[：:]\\s*(.+)$`);
      const mPerOp = perOpRe.exec(line);
      if (mPerOp) {
        const opName = mPerOp[1].trim();
        const equipsStr = mPerOp[2].trim();
        if (opName && equipsStr && !/[；;。]/.test(opName) && !/[；;。：:]/.test(equipsStr)) {
          const equipCounts = new Map<string, number>();
          for (const tok of equipsStr.split(/[、,，+＋/／]+/).map(s => s.trim()).filter(Boolean)) {
            equipCounts.set(tok, (equipCounts.get(tok) ?? 0) + 1);
          }
          if (equipCounts.size > 0) {
            return {
              line,
              kind: 'per-op',
              stage: phase,
              opName,
              opKey: normalizeOpKey(opName) || opName,
              equipCounts,
            };
          }
        }
      }
      const summaryRe = new RegExp(`^(?:【${escapeRegExp(phase)}】|\\[${escapeRegExp(phase)}\\]|${escapeRegExp(phase)})\\s*[：:]\\s*(.+)$`);
      const mSummary = summaryRe.exec(line);
      if (mSummary) {
        return {
          line,
          kind: 'stage-summary',
          stage: phase,
          summaryBody: mSummary[1].trim(),
        };
      }
    }

    const fallbackPerOp = /^(.+?)\s+·\s+([^：:]+?)\s*[：:]\s*(.+)$/.exec(line);
    if (fallbackPerOp) {
      const stage = fallbackPerOp[1].trim();
      const opName = fallbackPerOp[2].trim();
      const equipsStr = fallbackPerOp[3].trim();
      if (stage && opName && equipsStr && !/[；;。]/.test(opName) && !/[；;。：:]/.test(equipsStr)) {
        const equipCounts = new Map<string, number>();
        for (const tok of equipsStr.split(/[、,，+＋/／]+/).map(s => s.trim()).filter(Boolean)) {
          equipCounts.set(tok, (equipCounts.get(tok) ?? 0) + 1);
        }
        if (equipCounts.size > 0) {
          return {
            line,
            kind: 'per-op',
            stage,
            opName,
            opKey: normalizeOpKey(opName) || opName,
            equipCounts,
          };
        }
      }
    }

    return { line, kind: 'general', summaryBody: line };
  });

  const stageSummaryBodies = new Map<string, string[]>();
  const generalSummaryBodies: string[] = [];
  const perOpDistinctEquipByOp = new Map<string, Set<string>>();
  const knownOpsMap = new Map<string, { name: string; key: string }>();

  for (const name of knownStageOpNames) {
    const clean = name.trim();
    if (!clean) continue;
    const key = normalizeOpKey(clean) || clean;
    if (!knownOpsMap.has(key)) knownOpsMap.set(key, { name: clean, key });
  }
  for (const item of parsed) {
    if (item.kind === 'per-op' && item.opName && item.opKey && item.equipCounts) {
      if (!knownOpsMap.has(item.opKey)) knownOpsMap.set(item.opKey, { name: item.opName, key: item.opKey });
      const sig = [...item.equipCounts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}*${v}`).join('|');
      const set = perOpDistinctEquipByOp.get(item.opKey) ?? new Set<string>();
      set.add(sig);
      perOpDistinctEquipByOp.set(item.opKey, set);
    } else if (item.kind === 'stage-summary' && item.stage && item.summaryBody) {
      const list = stageSummaryBodies.get(item.stage) ?? [];
      list.push(item.summaryBody);
      stageSummaryBodies.set(item.stage, list);
    } else if (item.kind === 'general' && item.summaryBody) {
      generalSummaryBodies.push(item.summaryBody);
    }
  }

  const knownOps = [...knownOpsMap.values()];
  const stageOpSegments = new Map<string, Map<string, string>>();
  for (const [stage, bodies] of stageSummaryBodies) {
    stageOpSegments.set(stage, extractOperatorSegments(bodies.join('；'), knownOps));
  }
  const generalOpSegments = generalSummaryBodies.length > 0
    ? extractOperatorSegments(generalSummaryBodies.join('；'), knownOps)
    : new Map<string, string>();

  return parsed
    .filter(item => {
      if (item.kind !== 'per-op' || !item.stage || !item.opKey || !item.equipCounts) return true;
      const sameStageSeg = stageOpSegments.get(item.stage)?.get(item.opKey);
      if (sameStageSeg && segmentCoversEquips(sameStageSeg, item.equipCounts)) {
        return false;
      }
      if ((perOpDistinctEquipByOp.get(item.opKey)?.size ?? 0) <= 1) {
        const generalSeg = generalOpSegments.get(item.opKey);
        if (generalSeg && segmentCoversEquips(generalSeg, item.equipCounts)) {
          return false;
        }
      }
      return true;
    })
    .map(item => item.line);
}

export interface RoundTimelineRow {
  round: number;
  badge: ReturnType<typeof roundTierBadge>;
  displayText: string;
  fullText: string;
}

function splitDerivedPrefix(text: string): { derived: boolean; body: string } {
  const m = /^【推导】\s*/.exec(text);
  return m ? { derived: true, body: text.slice(m[0].length).trim() } : { derived: false, body: text.trim() };
}

function stripLeadingRoundOrPhase(body: string, round: number, phaseName: string): string {
  let out = body.trim();
  const roundPrefixRe = new RegExp(`^(?:R0?${round}|第?${round}回合)(?:\\s*[：:·\\-—|｜]\\s*|\\s+)`, 'i');
  const m1 = roundPrefixRe.exec(out);
  if (m1 && out.length - m1[0].length >= 4) {
    out = out.slice(m1[0].length).trim();
  }
  if (phaseName && phaseName.length >= 2) {
    const escapedPhase = phaseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const phaseRe = new RegExp(`^${escapedPhase}(?:\\s*[：:·\\-—|｜]\\s*|\\s+)`);
    const m2 = phaseRe.exec(out);
    if (m2 && out.length - m2[0].length >= 4) {
      out = out.slice(m2[0].length).trim();
    }
  }
  return out;
}

function stripSharedClausePrefix(text: string, peers: readonly string[]): string {
  if (!text || peers.length === 0) return text;
  let bestCut = 0;
  for (const peer of peers) {
    if (!peer || peer === text) continue;
    let common = 0;
    const limit = Math.min(text.length, peer.length);
    while (common < limit && text[common] === peer[common]) common++;
    if (common < 3) continue;
    const slice = text.slice(0, common);
    const strongDelim = /^(.{2,}?[：:·|｜]\s*)/.exec(slice);
    const softDelim = common >= 5 ? /^(.{4,}?[；;。，,\s]+)/.exec(slice) : null;
    const cut = Math.max(strongDelim?.[1].length ?? 0, softDelim?.[1].length ?? 0);
    if (cut > bestCut && text.length - cut >= 4) {
      bestCut = cut;
    }
  }
  return bestCut > 0 ? text.slice(bestCut).trim() : text;
}

function extractRoundSpecificClause(clauses: readonly string[], round: number): string | null {
  const exactRe = new RegExp(`(?:^|[^\\d~～\\-])(?:R0?${round}|第?${round}回合)(?!\\d|[~～\\-]\\d)`, 'i');
  const rangeStartRe = new RegExp(`(?:^|[^\\d])(?:R0?${round}|${round})[~～\\-]\\d`, 'i');
  for (const clause of clauses) {
    if (exactRe.test(clause)) return clause;
  }
  for (const clause of clauses) {
    if (rangeStartRe.test(clause)) return clause;
  }
  return null;
}

function mentionsOtherRound(text: string, round: number): boolean {
  const matches = text.matchAll(/(?:R0?(\d{1,2})|第?(\d{1,2})回合)/gi);
  for (const m of matches) {
    const num = Number(m[1] || m[2]);
    if (num >= 1 && num <= 15 && num !== round) return true;
  }
  return false;
}

export function buildRoundTimelineRows(comp: MetaCompGuide): RoundTimelineRow[] {
  const rawEntries = Array.from({ length: 15 }, (_, idx) => {
    const round = idx + 1;
    const rPace = getRecommendedPaceForRound(comp, round);
    const fullText = stripMarkdownBold(rPace.currentAction || rPace.activePhaseName || '').trim();
    const { derived, body } = splitDerivedPrefix(fullText);
    const cleaned = stripLeadingRoundOrPhase(body || rPace.activePhaseName || '', round, rPace.activePhaseName);
    return {
      round,
      badge: roundTierBadge(comp.roundPace, round),
      phaseName: rPace.activePhaseName,
      fullText,
      derived,
      cleaned,
    };
  });

  const phaseByName = new Map(comp.phases.map(p => [p.phaseName, p]));
  const phaseGroups = new Map<string, typeof rawEntries>();
  for (const entry of rawEntries) {
    const list = phaseGroups.get(entry.phaseName) ?? [];
    list.push(entry);
    phaseGroups.set(entry.phaseName, list);
  }

  const usedSummaryByPhase = new Map<string, Set<string>>();

  return rawEntries.map(entry => {
    const group = phaseGroups.get(entry.phaseName) ?? [entry];
    const distinctInGroup = [...new Set(group.map(g => g.cleaned).filter(Boolean))];
    const { tier, isLevelUp, label } = entry.badge;
    const phase = phaseByName.get(entry.phaseName);
    let summary = entry.cleaned;

    if (distinctInGroup.length > 1) {
      summary = stripSharedClausePrefix(summary, distinctInGroup);
      summary = stripLeadingRoundOrPhase(summary, entry.round, entry.phaseName);
    } else if (group.length > 1) {
      const rawClauses: string[] = [];
      for (const line of phase?.keyActions ?? []) {
        const cleanLine = stripMarkdownBold(line).replace(/^【推导】\s*/, '').trim();
        if (!cleanLine) continue;
        for (const seg of cleanLine.split(/[。；;\n]+/)) {
          const t = seg.trim();
          if (t) rawClauses.push(t);
          for (const sub of t.split(/[，,]+/)) {
            const st = sub.trim();
            if (st && st !== t) rawClauses.push(st);
          }
        }
      }
      for (const seg of entry.cleaned.split(/[。；;\n]+/)) {
        const t = seg.trim();
        if (t && !rawClauses.includes(t)) rawClauses.push(t);
      }

      const used = usedSummaryByPhase.get(entry.phaseName) ?? new Set<string>();
      usedSummaryByPhase.set(entry.phaseName, used);

      const roundClause = extractRoundSpecificClause(rawClauses, entry.round);
      const isFirstInGroup = group[0].round === entry.round;

      if (roundClause && (!isFirstInGroup || roundClause.length < entry.cleaned.length)) {
        summary = stripLeadingRoundOrPhase(roundClause, entry.round, entry.phaseName);
      } else if (isFirstInGroup) {
        summary = entry.cleaned.split(/[。；;\n]/)[0]?.trim() || entry.cleaned;
      } else if (isLevelUp) {
        const tierPat = new RegExp(`(?:升|上|拉|进|到|点)?(?:${tier}|${CN_TIER_NUM[tier] ?? ''})本`);
        const tierClause = rawClauses.find(c => tierPat.test(c) && !used.has(c) && !mentionsOtherRound(c, entry.round));
        if (tierClause) {
          summary = tierClause;
        } else {
          const extraLine = (phase?.keyActions ?? [])
            .map(l => stripMarkdownBold(l).replace(/^【推导】\s*/, '').trim())
            .find(l => l && l !== entry.cleaned && !used.has(l) && !mentionsOtherRound(l, entry.round));
          summary = `${label} · ${extraLine || phase?.covenantTarget || entry.phaseName || summary}`;
        }
      } else {
        const extraAction = (phase?.keyActions ?? [])
          .map(l => stripMarkdownBold(l).replace(/^【推导】\s*/, '').trim())
          .find(l => l && l !== entry.cleaned && !used.has(l) && !mentionsOtherRound(l, entry.round));
        if (extraAction) {
          summary = extraAction;
        } else {
          const extraClause = entry.cleaned
            .split(/[。；;，,]+/)
            .map(s => s.trim())
            .find(s => s.length >= 4 && !used.has(s) && !mentionsOtherRound(s, entry.round));
          if (extraClause && extraClause !== entry.cleaned) {
            summary = extraClause;
          } else if (group[group.length - 1].round === entry.round && phase?.covenantTarget && !used.has(`阶段目标：${phase.covenantTarget}`)) {
            summary = `阶段目标：${phase.covenantTarget}`;
          } else {
            summary = `延续「${entry.phaseName || label}」运营节奏`;
          }
        }
      }
      used.add(summary);
      const leadPiece = summary.split(/[，,]+/)[0]?.trim();
      if (leadPiece) used.add(leadPiece);
    }

    const displayText = entry.derived ? `【推导】${summary}` : summary;
    return {
      round: entry.round,
      badge: entry.badge,
      displayText,
      fullText: entry.fullText || summary,
    };
  });
}
