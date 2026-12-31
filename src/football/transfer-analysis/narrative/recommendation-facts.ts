import {
  POSITION_LABELS,
  type ObservedPositionOrUnknown,
} from '../../squad/position-mapping.js';
import {
  ADVERSE_REASON_CODES,
  REVIEW_REASON_CODES,
  type RankingReasonCode,
  type RankingTier,
  type RecruitmentSelectionSummary,
} from '../selection/recruitment-selection.dto.js';
import type {
  AnalysisEvidence,
  PerformanceStatistic,
  SuitabilityComponent,
  TransferAnalysisCoverage,
  TransferRecommendation,
  SquadNeed,
} from '../transfer-analysis.dto.js';

/*
 * What may be said about the final list: short statements made by the
 * application from verified evidence, each with a reference. The application's
 * own explanations are composed from them, and they are all that the LLM
 * explanation phase is given. Pure.
 */

export interface NarrativeFact {
  ref: string;
  text: string;
}

export interface PlayerFacts {
  playerId: string;
  name: string;
  facts: NarrativeFact[];
  /** References of concerns that an explanation must not leave out. */
  concerns: string[];
}

export interface ReportFacts {
  /** About the club, its needs and the selection as a whole. */
  report: NarrativeFact[];
  /** In rank order. */
  players: PlayerFacts[];
}

export type NarrativeTexts = Pick<
  TransferRecommendation,
  'explanation' | 'strengths' | 'risks' | 'uncertainties'
>;

/** A finished recommendation, whoever explains it. */
export type RankedRecommendation = Omit<
  TransferRecommendation,
  keyof NarrativeTexts
> &
  Required<
    Pick<
      TransferRecommendation,
      'feasibility' | 'ranking' | 'recruitmentPreference'
    >
  >;

/** The parts of a finished report that its texts are about. */
export interface NarrativeSubject {
  squadNeeds: readonly SquadNeed[];
  recommendations: readonly RankedRecommendation[];
  recruitment: Omit<RecruitmentSelectionSummary, 'narrative'>;
  dataCoverage: TransferAnalysisCoverage;
  requested: number;
}

const TIER_STATEMENTS: Readonly<Record<RankingTier, string>> = {
  no_identified_barrier:
    'First priority tier: the evidence held identifies no barrier. That does not establish that a transfer could be made.',
  needs_review:
    'Second priority tier: evidence that bears on the request is missing or inconclusive, and has to be reviewed.',
  documented_adverse_signals:
    'Last priority tier: at least one adverse signal is documented.',
};

export function isConcern(code: RankingReasonCode): boolean {
  return (
    [...ADVERSE_REASON_CODES, ...REVIEW_REASON_CODES] as RankingReasonCode[]
  ).includes(code);
}

export function reportFacts(subject: NarrativeSubject): ReportFacts {
  return {
    report: [
      {
        ref: 'report.club',
        text: `The club analysis covers ${count(subject.dataCoverage.targetClubMatches, 'ingested match', 'ingested matches')}.`,
      },
      ...subject.squadNeeds.map((need) => ({
        ref: `report.need.${need.position}`,
        text: `Identified need: ${positionLabel(need.position)}, ${need.priority} priority. ${need.evidence.map(describeEvidence).filter(Boolean).join(' ')}`.trim(),
      })),
      { ref: 'report.selection', text: selectionStatement(subject) },
      { ref: 'report.scope', text: subject.recruitment.scope },
      ...subject.recommendations.map((item) => ({
        ref: `report.rank.${item.rank}`,
        text: `Rank ${item.rank}: ${headline(item)}`,
      })),
    ],
    players: subject.recommendations.map(playerFacts),
  };
}

export function playerFacts(item: RankedRecommendation): PlayerFacts {
  const ref = (name: string) => `r${item.rank}.${name}`;
  const { signals, fee } = item.feasibility;
  const known = [
    ['fee', fee],
    ['rivalry', signals.rivalry],
    ['recent_transfer', signals.recentTransfer],
    ['availability', signals.availability],
    ['reputation', signals.reputation],
  ] as const;

  return {
    playerId: item.player.playerId,
    name: item.player.name,
    facts: [
      { ref: ref('score'), text: scoreStatement(item) },
      { ref: ref('sample'), text: sampleStatement(item) },
      { ref: ref('club'), text: clubStatement(item) },
      ...item.suitability.breakdown.map((component) => ({
        ref: ref(`component.${component.criterion}`),
        text: componentStatement(component, item.statistics),
      })),
      {
        ref: ref('confidence'),
        text: `Evidence confidence is ${item.evidenceConfidence.level}. ${item.evidenceConfidence.rationale.join(' ')}`,
      },
      { ref: ref('tier'), text: TIER_STATEMENTS[item.ranking.tier] },
      ...item.ranking.reasons.map((reason) => ({
        ref: ref(`reason.${reason.code}`),
        text: reason.statement,
      })),
      // What is unknown is said once, by `reasons`, where it matters.
      ...known
        .filter(([, finding]) => finding.status !== 'unknown')
        .map(([name, finding]) => ({
          ref: ref(`signal.${name}`),
          text: finding.statement,
        })),
      { ref: ref('signal.sporting'), text: signals.sporting.statement },
      ...preferenceFacts(item).map(({ name, text }) => ({
        ref: ref(name),
        text,
      })),
    ],
    concerns: [
      ...item.ranking.reasons
        .filter((reason) => isConcern(reason.code))
        .map((reason) => ref(`reason.${reason.code}`)),
      ...(ageLeavesPreferenceOpen(item) ? [ref('preference.age')] : []),
    ],
  };
}

/** Nothing for a club without a profile and a player without a recorded age. */
function preferenceFacts({
  recruitmentPreference: { profile, age, adjustment, limitations },
}: RankedRecommendation): { name: string; text: string }[] {
  return [
    ...(profile || age.evidence.length > 0
      ? [{ name: 'preference.age', text: age.statement }]
      : []),
    ...(profile
      ? [
          { name: 'preference.adjustment', text: adjustment.statement },
          { name: 'preference.basis', text: limitations.join(' ') },
        ]
      : []),
  ];
}

/** The profile asks for an age that the evidence does not give. */
function ageLeavesPreferenceOpen({
  recruitmentPreference: { adjustment },
}: RankedRecommendation): boolean {
  return adjustment.reason === 'age_unknown';
}

// --- The application's own texts ---------------------------------------------

/** Component scores from which one counts as a strength, or a risk below. */
const STRONG_COMPONENT = 60;
const WEAK_COMPONENT = 25;
const MAX_STRENGTHS = 3;

export function applicationTexts(item: RankedRecommendation): NarrativeTexts {
  const scored = item.suitability.breakdown
    .filter((component) => component.status === 'scored')
    .toSorted(
      (a, b) =>
        b.score! * b.weight - a.score! * a.weight || b.score! - a.score!,
    );
  const strong = scored.filter((item) => item.score! >= STRONG_COMPONENT);
  const statement = (component: SuitabilityComponent) =>
    componentStatement(component, item.statistics);
  const statements = (codes: readonly string[]) =>
    item.ranking.reasons
      .filter((reason) => codes.includes(reason.code))
      .map((reason) => reason.statement);

  return {
    explanation: [
      scoreStatement(item),
      sampleStatement(item),
      TIER_STATEMENTS[item.ranking.tier],
      ...(item.recruitmentPreference.profile?.enabled
        ? [item.recruitmentPreference.adjustment.statement]
        : []),
    ].join(' '),
    strengths:
      strong.length > 0
        ? strong.slice(0, MAX_STRENGTHS).map(statement)
        : // Never presented as strong: it is only the best of the breakdown.
          [`Highest contribution to the score. ${statement(scored[0])}`],
    risks: [
      ...statements(ADVERSE_REASON_CODES),
      ...scored.filter((item) => item.score! < WEAK_COMPONENT).map(statement),
    ],
    uncertainties: [
      ...statements(REVIEW_REASON_CODES),
      ...(ageLeavesPreferenceOpen(item)
        ? [item.recruitmentPreference.age.statement]
        : []),
      ...item.suitability.breakdown
        .filter((component) => component.status === 'unavailable')
        .map(statement),
      ...(item.evidenceConfidence.level === 'high'
        ? []
        : [
            `Evidence confidence is ${item.evidenceConfidence.level}. ${item.evidenceConfidence.rationale.join(' ')}`,
          ]),
    ],
  };
}

export function applicationSummary(subject: NarrativeSubject): string {
  const needs = subject.squadNeeds.map(
    (need) => `${positionLabel(need.position)} (${need.priority} priority)`,
  );
  const listed = subject.recommendations.map(
    (item) => `${item.rank}. ${headline(item)}`,
  );

  return [
    `The club analysis covers ${count(subject.dataCoverage.targetClubMatches, 'ingested match', 'ingested matches')}.`,
    needs.length > 0
      ? `Identified needs: ${needs.join(', ')}.`
      : 'It identified no squad need.',
    selectionStatement(subject),
    ...listed,
    ...(needs.length > 0 ? [subject.recruitment.scope] : []),
  ].join(' ');
}

// --- Statements --------------------------------------------------------------

function selectionStatement({
  recruitment: { pool },
  recommendations,
  requested,
}: NarrativeSubject): string {
  const excluded = pool.excludedSellingClub + pool.excludedAboveFeeCap;
  const joined = pool.excludedAlreadyAtClub ?? 0;
  const lent = pool.excludedOnLoanFromClub ?? 0;

  return [
    `Of ${count(pool.distinctPlayers, 'player', 'players')} considered, ${pool.scored} had enough evidence to be scored`,
    excluded > 0 ? ` and ${excluded} of those were excluded by policy` : '',
    joined > 0
      ? `. ${joined} of those scored ${joined === 1 ? 'was' : 'were'} left out as documented to have already moved to the club`
      : '',
    lent > 0
      ? `. ${lent} of those scored ${lent === 1 ? 'was' : 'were'} left out as documented to have been signed by the club and lent out this season, though no loan end date is held to confirm that ${lent === 1 ? 'the loan is' : 'the loans are'} still running`
      : '',
    `. ${recommendations.length} of ${requested} requested recommendations are made.`,
  ].join('');
}

const TIER_LABELS: Readonly<Record<RankingTier, string>> = {
  no_identified_barrier: 'no barrier identified in the evidence held',
  needs_review: 'needs review',
  documented_adverse_signals: 'adverse signals documented',
};

function headline(item: RankedRecommendation): string {
  const { points, rankingScore } = item.recruitmentPreference.adjustment;
  // Else a lower score above a higher one would go unexplained.
  const adjusted =
    points === 0
      ? ''
      : ` (ordered as ${rankingScore} for the configured age preference)`;

  return `${item.player.name}, ${positionLabel(item.role.position)}, suitability ${item.suitability.score} of 100${adjusted}, ${TIER_LABELS[item.ranking.tier]}.`;
}

function scoreStatement(item: RankedRecommendation): string {
  return `${item.player.name} is ranked ${item.rank} with a suitability score of ${item.suitability.score} of 100 for ${positionLabel(item.role.position)}, which measures closeness to a heuristic role profile.`;
}

function sampleStatement({ statistics }: RankedRecommendation): string {
  const value = (metric: string) =>
    statistics.find((item) => item.metric === metric)?.value ?? null;
  const [matches, minutes] = [value('appearances'), value('minutesPlayed')];

  return matches === null || minutes === null
    ? 'The number of observed appearances or minutes was not reported.'
    : `The evidence is ${count(matches, 'observed appearance', 'observed appearances')} and ${minutes} minutes.`;
}

function clubStatement({
  mostRecentObservedClub: recent,
}: RankedRecommendation): string {
  return recent.club
    ? `Most recently observed for ${recent.club.name}, on ${recent.lastAppearanceDate}. That does not establish current registration.`
    : `The most recent observed club is ambiguous: ${recent.clubs.map((club) => club.name).join(', ')}.`;
}

function componentStatement(
  { criterion, status, score, weight }: SuitabilityComponent,
  statistics: readonly PerformanceStatistic[],
): string {
  const label = metricLabel(criterion);
  const statistic = statistics.find((item) => item.metric === criterion);
  const share = `${Math.round(weight * 100)}% of the profile`;

  if (status === 'unavailable') {
    return `${label} could not be scored from the evidence held, and earns no credit (${share}).`;
  }

  return statistic && statistic.value !== null
    ? `${label}: ${round(statistic.value)}, scoring ${score} of 100 against the profile (${share}).`
    : `${label} scores ${score} of 100 (${share}).`;
}

function describeEvidence(evidence: AnalysisEvidence): string {
  switch (evidence.kind) {
    case 'position_usage':
      return `${sentenceCase(positionLabel(evidence.position))}: ${count(evidence.totalStarts, 'start', 'starts')} by ${count(evidence.distinctPlayers, 'player', 'players')} over ${count(evidence.clubMatches, 'club match', 'club matches')}.`;
    case 'formation':
      return `Formation ${evidence.formation} in ${evidence.matches} of ${count(evidence.matchesWithFormation, 'match', 'matches')} with a reported formation.`;
    case 'team_metric':
      return evidence.value === null
        ? ''
        : `Team ${metricLabel(evidence.metric.split('.')[1]).toLowerCase()} (${evidence.measure.replace('_', ' ')}): ${round(evidence.value)}.`;
    case 'player_metric':
      // Named by id only, which would mean nothing to a reader.
      return '';
  }
}

export function positionLabel(position: ObservedPositionOrUnknown): string {
  return POSITION_LABELS[position].toLowerCase();
}

/** `aerialsWon.per90` as "Aerials won per 90 minutes". */
export function metricLabel(id: string): string {
  const [key, kind] = id.split('.');
  const words = key
    .replaceAll('_', ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();

  return sentenceCase(kind === 'per90' ? `${words} per 90 minutes` : words);
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function count(value: number, one: string, many: string): string {
  return `${value} ${value === 1 ? one : many}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
