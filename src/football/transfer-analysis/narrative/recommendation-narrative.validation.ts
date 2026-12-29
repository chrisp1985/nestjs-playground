import { requiredId } from '../../recruitment/transfer-candidate.validation.js';
import { mentionsName } from '../transfer-analysis.evidence.js';
import {
  exactObject,
  list,
  text,
  TRANSFER_ANALYSIS_LIMITS,
} from '../transfer-analysis.validation-primitives.js';
import type {
  NarrativeFact,
  NarrativeTexts,
  ReportFacts,
} from './recommendation-facts.js';

/*
 * Validation of the texts an LLM wrote about the final list. Whatever fails
 * discards all of them, and the application's own texts are used: they are
 * never repaired or mixed.
 *
 * It establishes that the texts cover exactly the final players in order,
 * cite only facts supplied about that player, use no figure and no
 * feasibility claim that the cited facts lack, leave out no concern, and name
 * no player who should not be named. It cannot establish that a sentence is a
 * fair reading of the facts it cites. Scores, ranks, fees and eligibility are
 * not part of the output, so they cannot be changed by it.
 */

export interface CitedText {
  text: string;
  /** References of the facts it rests on; at least one. */
  evidence: string[];
}

export interface PlayerNarrativeDraft {
  playerId: string;
  explanation: CitedText;
  /** At least one. */
  strengths: CitedText[];
  risks: CitedText[];
  uncertainties: CitedText[];
}

export interface NarrativeDraft {
  executiveSummary: CitedText;
  /** Exactly the final players, in rank order. */
  players: PlayerNarrativeDraft[];
}

export interface Narrative {
  executiveSummary: string;
  /** In rank order. */
  players: NarrativeTexts[];
}

export class InvalidRecommendationNarrativeError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid recommendation narrative: ${issues.join('; ')}`);
    this.name = 'InvalidRecommendationNarrativeError';
  }
}

const MAX_LIST_ENTRIES = 10;

/**
 * Words that claim something about a transfer or an age which the match data
 * cannot show. Allowed only where a cited fact uses the same word.
 */
const CLAIM_WORDS =
  /(?<![\p{L}\p{N}])(affordable|aged?|attainable|available|bargain|cheap|contract(?:s|ed|ual)?|feasible|guaranteed|injur(?:y|ies|ed)|obtainable|profit(?:s|able)?|realistic|resale|teenager|unavailable|valuation|valued|veteran|wages?|willing|unwilling|youngster)(?![\p{L}\p{N}])/giu;

const NUMBERS = /\d[\d,]*(?:\.\d+)?/g;

/**
 * @param poolNames every player considered, by player id, so that nobody
 *   outside the final list is named.
 */
export function decodeNarrative(
  response: string,
  facts: ReportFacts,
  poolNames: ReadonlyMap<string, string>,
): Narrative {
  let decoded: unknown;

  try {
    decoded = JSON.parse(response);
  } catch {
    throw new InvalidRecommendationNarrativeError([
      'the narrative is not valid JSON',
    ]);
  }

  const issues: string[] = [];
  const draft = narrativeDraft(decoded, issues);

  if (draft && issues.length === 0) {
    checkNarrative(draft, facts, poolNames, issues);
  }

  if (!draft || issues.length > 0) {
    throw new InvalidRecommendationNarrativeError(
      issues.length ? issues : ['the narrative is invalid'],
    );
  }

  const plain = (items: readonly CitedText[]) => items.map((item) => item.text);

  return {
    executiveSummary: draft.executiveSummary.text,
    players: draft.players.map((player) => ({
      explanation: player.explanation.text,
      strengths: plain(player.strengths),
      risks: plain(player.risks),
      uncertainties: plain(player.uncertainties),
    })),
  };
}

// --- Content -----------------------------------------------------------------

function checkNarrative(
  draft: NarrativeDraft,
  facts: ReportFacts,
  poolNames: ReadonlyMap<string, string>,
  issues: string[],
): void {
  const expected = facts.players.map((player) => player.playerId);
  const actual = draft.players.map((player) => player.playerId);

  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    issues.push(
      'players must be exactly the final recommendations, in rank order',
    );
    return;
  }

  const finalNames = new Set(facts.players.map((player) => player.name));
  const outsiders = [...new Set(poolNames.values())].filter(
    (name) => !finalNames.has(name),
  );

  checkText(
    draft.executiveSummary,
    'executiveSummary',
    [...facts.report, ...facts.players.flatMap((player) => player.facts)],
    outsiders,
    issues,
  );

  draft.players.forEach((player, index) => {
    const subject = facts.players[index];
    const field = `players[${index}]`;
    const others = [
      ...outsiders,
      ...[...finalNames].filter((name) => name !== subject.name),
    ];
    // The ranking of the other players is no evidence about this one.
    const allowed = [
      ...facts.report.filter((fact) => !fact.ref.startsWith('report.rank.')),
      ...subject.facts,
    ];
    const check = (item: CitedText, path: string) =>
      checkText(item, `${field}.${path}`, allowed, others, issues);

    check(player.explanation, 'explanation');

    for (const key of ['strengths', 'risks', 'uncertainties'] as const) {
      player[key].forEach((item, position) =>
        check(item, `${key}[${position}]`),
      );
    }

    const raised = new Set(
      [...player.risks, ...player.uncertainties].flatMap(
        (item) => item.evidence,
      ),
    );

    for (const concern of subject.concerns) {
      if (!raised.has(concern)) {
        issues.push(`${field} leaves out ${concern} as a risk or uncertainty`);
      }
    }
  });
}

function checkText(
  { text: statement, evidence }: CitedText,
  field: string,
  allowed: readonly NarrativeFact[],
  forbiddenNames: readonly string[],
  issues: string[],
): void {
  const byRef = new Map(allowed.map((fact) => [fact.ref, fact.text]));
  const unknown = evidence.filter((ref) => !byRef.has(ref));

  if (unknown.length > 0) {
    issues.push(`${field} cites unknown evidence: ${unknown.join(', ')}`);
  }

  const cited = evidence.map((ref) => byRef.get(ref) ?? '').join('\n');
  const citedNumbers = new Set(numbersIn(cited));
  const madeUp = numbersIn(statement).filter((item) => !citedNumbers.has(item));

  if (madeUp.length > 0) {
    issues.push(
      `${field} states figures its evidence does not have: ${madeUp.join(', ')}`,
    );
  }

  const citedClaims = new Set(claimsIn(cited));
  const unsupported = claimsIn(statement).filter(
    (word) => !citedClaims.has(word),
  );

  if (unsupported.length > 0) {
    issues.push(
      `${field} makes claims its evidence does not: ${unsupported.join(', ')}`,
    );
  }

  if (forbiddenNames.some((name) => mentionsName(statement, name))) {
    issues.push(`${field} names a player it is not about`);
  }
}

function numbersIn(value: string): number[] {
  return (value.match(NUMBERS) ?? []).map((item) =>
    Number(item.replaceAll(',', '')),
  );
}

function claimsIn(value: string): string[] {
  return (value.match(CLAIM_WORDS) ?? []).map((item) => item.toLowerCase());
}

// --- Shape -------------------------------------------------------------------

function narrativeDraft(
  value: unknown,
  issues: string[],
): NarrativeDraft | null {
  const record = exactObject(
    value,
    'narrative',
    ['executiveSummary', 'players'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const executiveSummary = citedText(
    record.executiveSummary,
    'executiveSummary',
    issues,
  );
  const players = list(
    record.players,
    'players',
    1,
    TRANSFER_ANALYSIS_LIMITS.maxRecommendations,
    issues,
    playerNarrative,
  );

  return executiveSummary && players ? { executiveSummary, players } : null;
}

function playerNarrative(
  value: unknown,
  field: string,
  issues: string[],
): PlayerNarrativeDraft | null {
  const record = exactObject(
    value,
    field,
    ['playerId', 'explanation', 'strengths', 'risks', 'uncertainties'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const texts = (key: 'strengths' | 'risks' | 'uncertainties', min: number) =>
    list(
      record[key],
      `${field}.${key}`,
      min,
      MAX_LIST_ENTRIES,
      issues,
      citedText,
    );
  const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
  const explanation = citedText(
    record.explanation,
    `${field}.explanation`,
    issues,
  );
  const strengths = texts('strengths', 1);
  const risks = texts('risks', 0);
  const uncertainties = texts('uncertainties', 0);

  return playerId !== null && explanation && strengths && risks && uncertainties
    ? { playerId, explanation, strengths, risks, uncertainties }
    : null;
}

function citedText(
  value: unknown,
  field: string,
  issues: string[],
): CitedText | null {
  const record = exactObject(
    value,
    field,
    ['text', 'evidence'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const statement = text(record.text, `${field}.text`, issues);
  const evidence = list(
    record.evidence,
    `${field}.evidence`,
    1,
    TRANSFER_ANALYSIS_LIMITS.maxEvidenceItems,
    issues,
    text,
  );

  return statement !== null && evidence ? { text: statement, evidence } : null;
}
