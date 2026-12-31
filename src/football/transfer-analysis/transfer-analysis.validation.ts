import { findCandidateMetric } from '../recruitment/candidate-metrics.js';
import {
  boundedInteger,
  oneOf,
  optionalArray,
  optionalPositions,
  plainObject,
  requiredId,
  SEARCH_LIMITS,
} from '../recruitment/transfer-candidate.validation.js';
import {
  OBSERVED_POSITIONS,
  UNKNOWN_POSITION,
} from '../squad/position-mapping.js';
import type {
  MetricCoverage,
  MinutesBasis,
} from '../statistics/player-metrics.js';
import type { FormationFrequency } from '../tactics/team-tactical.dto.js';
import {
  TEAM_TACTICAL_METRICS,
  type TeamMetricCoverage,
  type TeamMetricDefinition,
  type TeamMetricMethod,
} from '../tactics/team-tactical-metrics.js';
import {
  ASSESSMENT_STATUSES,
  CONFIDENCE_LEVELS,
  PRIORITIES,
  STANDING_TRANSFER_ANALYSIS_LIMITATIONS,
  SUITABILITY_COMPONENT_STATUSES,
  TEAM_METRIC_MEASURES,
  TRANSFER_ANALYSIS_LIMITATION_CODES,
  TRANSFER_ANALYSIS_OUTCOMES,
  type AnalysisEvidence,
  type EvidenceConfidence,
  type ObservedClubReference,
  type PerformanceStatistic,
  type RecommendationObservedClub,
  type RecommendationObservedPositions,
  type RecommendationShortfall,
  type RecruitmentPolicy,
  type SquadNeed,
  type SuitabilityAssessment,
  type SuitabilityComponent,
  type TacticalAssessment,
  type TacticalObservation,
  type TeamMetricMeasure,
  type TransferAnalysisCoverage,
  type TransferAnalysisCriteria,
  type TransferAnalysisLimitation,
  type TransferAnalysisResult,
  type TransferRecommendation,
} from './transfer-analysis.dto.js';
import {
  COMPETITIVE_COMPARISON_KINDS,
  COMPETITIVE_EVIDENCE_AVAILABILITIES,
  COMPETITIVE_EVIDENCE_GAPS,
  COMPETITIVE_EVIDENCE_STATUSES,
  RELATIVE_PERFORMANCES,
  SPORTING_BARRIER_STATUSES,
  type ClubCompetitiveEvidence,
  type ClubStandingEvidence,
  type CompetitiveComparison,
  type LeagueResultsEvidence,
  type RecommendationCompetitiveContext,
  type SportingBarrier,
} from './competitive-context/competitive-context.dto.js';
import {
  compareStandings,
  evidenceAvailability,
} from './competitive-context/competitive-context.rules.js';
import {
  checkFeasibility,
  transferFeasibility,
} from './feasibility/transfer-feasibility.validation.js';
import { RECRUITMENT_EVIDENCE_LIMITS } from './recruitment-evidence/recruitment-evidence.file.js';
import { performanceMetricUnitOf } from './performance-metric-units.js';
import {
  checkRecruitmentPreference,
  recruitmentPreference,
} from './recruitment-preference/recruitment-preference.validation.js';
import {
  checkRankingOrder,
  checkSelection,
  recommendationRanking,
  recruitmentSummary,
  shortfallCauses,
} from './selection/recruitment-selection.validation.js';
import { rankingPolicyFeatures } from './selection/recruitment-ranking.policy.js';
import { BUDGET_ENFORCEMENTS } from './selection/recruitment-selection.dto.js';
import {
  boundedNumber,
  count,
  countsOf,
  exactObject,
  isoDate,
  list,
  nullableNumber,
  quoteRejected,
  text,
  textList,
  TRANSFER_ANALYSIS_LIMITS,
  unique,
  withPresent,
} from './transfer-analysis.validation-primitives.js';
import {
  assessMetricEvidence,
  criterionOf,
  findScoringProfile,
  roundScore,
  scoringProfileFor,
  type ScoringComponent,
} from './scoring/suitability-profiles.js';

export { performanceMetricUnitOf } from './performance-metric-units.js';
export {
  exactObject,
  list,
  quoteRejected,
  text,
  textList,
  TRANSFER_ANALYSIS_LIMITS,
  unique,
} from './transfer-analysis.validation-primitives.js';

/*
 * Runtime validation of the transfer analysis request and of its structured
 * result. Both are untrusted: the request comes from a caller, the result
 * from an LLM. Every field is type-checked and bounded, unknown fields are
 * rejected, and every problem is collected and reported at once, as in the
 * transfer candidate search validation whose primitives are reused here.
 *
 * Beyond shape, the result is checked for internal consistency, so that the
 * workflow cannot return:
 *
 * - a metric that is not in the shared catalogues, or with another unit;
 * - a value without coverage (missing evidence presented as zero), or a
 *   null where coverage says the metric was reported;
 * - a suitability score that is not the weighted sum of its breakdown;
 * - a recommendation for the target club's own player, for a position
 *   outside the request, or for a need that was not identified;
 * - a competitive context about other clubs, or whose comparison does not
 *   follow from its own standings;
 * - a feasibility finding that does not follow from the policy and the
 *   evidence it quotes;
 * - an age or preference adjustment that does not follow from the profile and
 *   the evidence it quotes;
 * - a ranking tier, order or pool count that does not follow from the ranking
 *   policy, or a player whom the requested policy excludes;
 * - more recommendations than requested, or fewer without a reason.
 *
 * It cannot check that a value is the one a tool returned: that needs the
 * tool results and belongs to the orchestration service.
 */

export class InvalidTransferAnalysisRequestError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid transfer analysis request: ${issues.join('; ')}`);
    this.name = 'InvalidTransferAnalysisRequestError';
  }
}

export class InvalidTransferAnalysisResultError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid transfer analysis result: ${issues.join('; ')}`);
    this.name = 'InvalidTransferAnalysisResultError';
  }
}

// --- Request -----------------------------------------------------------------

const REQUEST_FIELDS = [
  'clubId',
  'season',
  'leagueId',
  'recruitmentLeagueIds',
  'recommendationCount',
  'positions',
] as const;

/** Well beyond any realistic list. */
const MAX_EXCLUDED_SELLING_CLUBS = 100;

export function validateTransferAnalysisRequest(
  input: unknown,
): TransferAnalysisCriteria {
  const issues: string[] = [];
  const criteria = requestCriteria(input, 'request', issues);

  if (!criteria || issues.length > 0) {
    throw new InvalidTransferAnalysisRequestError(
      issues.length ? issues : ['request is invalid'],
    );
  }

  return criteria;
}

function requestCriteria(
  input: unknown,
  field: string,
  issues: string[],
): TransferAnalysisCriteria | null {
  const before = issues.length;
  const request = plainObject(
    input,
    field,
    [...REQUEST_FIELDS, 'recruitmentPolicy'] as const,
    issues,
  );

  if (!request) {
    return null;
  }

  const clubId = requiredId(request.clubId, `${field}.clubId`, issues);
  const season = requiredId(request.season, `${field}.season`, issues);
  const leagueId =
    request.leagueId === undefined || request.leagueId === null
      ? null
      : requiredId(request.leagueId, `${field}.leagueId`, issues);
  const recruitmentLeagueIds = optionalLeagueIds(
    request.recruitmentLeagueIds,
    `${field}.recruitmentLeagueIds`,
    issues,
  );
  const recommendationCount = boundedInteger(
    request.recommendationCount,
    `${field}.recommendationCount`,
    TRANSFER_ANALYSIS_LIMITS.minRecommendations,
    TRANSFER_ANALYSIS_LIMITS.maxRecommendations,
    issues,
  );
  const positions = optionalPositions(request.positions, issues);
  const policy = recruitmentPolicy(
    request.recruitmentPolicy,
    `${field}.recruitmentPolicy`,
    issues,
  );

  if (
    issues.length > before ||
    clubId === null ||
    season === null ||
    recommendationCount === null
  ) {
    return null;
  }

  return {
    clubId,
    season,
    leagueId,
    recruitmentLeagueIds,
    recommendationCount,
    positions,
    ...(policy && { recruitmentPolicy: policy }),
  };
}

/**
 * Null when there is no policy, or an empty one. Any other field is
 * rejected, so a total transfer budget is never mistaken for the maximum per
 * player.
 */
function recruitmentPolicy(
  value: unknown,
  field: string,
  issues: string[],
): RecruitmentPolicy | null {
  if (value === undefined || value === null) {
    return null;
  }

  const policy = plainObject(
    value,
    field,
    [
      'maxFeePerPlayerGbp',
      'excludedSellingClubIds',
      'budgetEnforcement',
    ] as const,
    issues,
  );

  if (!policy) {
    return null;
  }

  const maxFeePerPlayerGbp =
    policy.maxFeePerPlayerGbp === undefined ||
    policy.maxFeePerPlayerGbp === null
      ? null
      : boundedInteger(
          policy.maxFeePerPlayerGbp,
          `${field}.maxFeePerPlayerGbp`,
          0,
          RECRUITMENT_EVIDENCE_LIMITS.maxFeeGbp,
          issues,
        );
  const enforcement =
    policy.budgetEnforcement === undefined || policy.budgetEnforcement === null
      ? 'advisory'
      : oneOf(
          policy.budgetEnforcement,
          `${field}.budgetEnforcement`,
          BUDGET_ENFORCEMENTS,
          issues,
        );

  if (
    enforcement === 'strict' &&
    (policy.maxFeePerPlayerGbp === undefined ||
      policy.maxFeePerPlayerGbp === null)
  ) {
    issues.push(
      `${field}.budgetEnforcement "strict" needs a maxFeePerPlayerGbp to enforce`,
    );
  }

  // Trimmed: an exclusion must not fail to match because of a stray space.
  const excludedSellingClubIds = optionalArray(
    policy.excludedSellingClubIds,
    `${field}.excludedSellingClubIds`,
    MAX_EXCLUDED_SELLING_CLUBS,
    issues,
  )
    .map((item, index) =>
      requiredId(item, `${field}.excludedSellingClubIds[${index}]`, issues),
    )
    .filter((id) => id !== null)
    .map((id) => id.trim());

  return maxFeePerPlayerGbp === null && excludedSellingClubIds.length === 0
    ? null
    : {
        maxFeePerPlayerGbp,
        excludedSellingClubIds: [...new Set(excludedSellingClubIds)],
        ...(enforcement === 'strict' && { budgetEnforcement: enforcement }),
      };
}

function optionalLeagueIds(
  value: unknown,
  field: string,
  issues: string[],
): string[] | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (!Array.isArray(value) || value.length === 0) {
    issues.push(
      `${field} must be a non-empty array; omit it to search every league`,
    );
    return null;
  }

  const ids = optionalArray(
    value,
    field,
    SEARCH_LIMITS.maxLeagueIds,
    issues,
  ).map((item, index) => requiredId(item, `${field}[${index}]`, issues));

  return ids.includes(null) ? null : [...new Set(ids as string[])];
}

// --- Result ------------------------------------------------------------------

const RESULT_FIELDS = [
  'outcome',
  'criteria',
  'executiveSummary',
  'tacticalAssessment',
  'squadNeeds',
  'recommendations',
  'shortfall',
  'missingEvidence',
  'dataCoverage',
  'limitations',
] as const;

const CRITERIA_FIELDS = REQUEST_FIELDS;

/**
 * Decodes the JSON an LLM returned and validates it as a result. Malformed
 * JSON is reported in the same way as a malformed result.
 */
export function decodeTransferAnalysisResult(
  text: string,
): TransferAnalysisResult {
  let decoded: unknown;

  try {
    decoded = JSON.parse(text);
  } catch {
    throw new InvalidTransferAnalysisResultError(['result is not valid JSON']);
  }

  return parseTransferAnalysisResult(decoded);
}

export function parseTransferAnalysisResult(
  input: unknown,
): TransferAnalysisResult {
  const issues: string[] = [];
  // Absent from results stored before the application selected candidates.
  const result = exactObject(
    input,
    'result',
    withPresent(input, RESULT_FIELDS, ['recruitment'] as const),
    issues,
  );

  if (!result) {
    throw new InvalidTransferAnalysisResultError(issues);
  }

  const outcome = oneOf(
    result.outcome,
    'outcome',
    TRANSFER_ANALYSIS_OUTCOMES,
    issues,
  );
  const criteriaRecord = exactObject(
    result.criteria,
    'criteria',
    withPresent(result.criteria, CRITERIA_FIELDS, [
      'recruitmentPolicy',
    ] as const),
    issues,
  );
  const criteria = criteriaRecord
    ? requestCriteria(criteriaRecord, 'criteria', issues)
    : null;
  const executiveSummary = text(
    result.executiveSummary,
    'executiveSummary',
    issues,
  );
  const tacticalAssessment = tactical(
    result.tacticalAssessment,
    'tacticalAssessment',
    issues,
  );
  const squadNeeds = list(
    result.squadNeeds,
    'squadNeeds',
    0,
    OBSERVED_POSITIONS.length,
    issues,
    squadNeed,
  );
  const recommendations = list(
    result.recommendations,
    'recommendations',
    0,
    TRANSFER_ANALYSIS_LIMITS.maxRecommendations,
    issues,
    recommendation,
  );
  const shortfall =
    result.shortfall === null
      ? null
      : recommendationShortfall(result.shortfall, 'shortfall', issues);
  const missingEvidence = textList(
    result.missingEvidence,
    'missingEvidence',
    0,
    issues,
  );
  const dataCoverage = coverage(result.dataCoverage, 'dataCoverage', issues);
  const limitations = list(
    result.limitations,
    'limitations',
    1,
    TRANSFER_ANALYSIS_LIMITATION_CODES.length,
    issues,
    limitation,
  );

  const recruitment = Object.hasOwn(result, 'recruitment')
    ? recruitmentSummary(result.recruitment, 'recruitment', issues)
    : undefined;

  if (squadNeeds) {
    unique(
      squadNeeds.map((need) => need.position),
      'squadNeeds',
      'position',
      issues,
    );
  }

  if (limitations) {
    const codes = limitations.map((item) => item.code);

    unique(codes, 'limitations', 'code', issues);

    for (const code of STANDING_TRANSFER_ANALYSIS_LIMITATIONS) {
      if (!codes.includes(code)) {
        issues.push(`limitations must include "${code}"`);
      }
    }
  }

  if (recommendations) {
    checkRecommendations(
      recommendations,
      criteria,
      squadNeeds,
      recruitment !== undefined,
      issues,
    );

    if (recruitment) {
      checkSelection(
        recruitment,
        { criteria, squadNeeds, recommendations, shortfall, dataCoverage },
        issues,
      );
    }
  }

  if (outcome && recommendations) {
    checkOutcome(
      outcome,
      criteria,
      squadNeeds,
      recommendations,
      shortfall,
      missingEvidence,
      issues,
    );
  }

  if (
    issues.length > 0 ||
    !outcome ||
    !criteria ||
    executiveSummary === null ||
    !tacticalAssessment ||
    !squadNeeds ||
    !recommendations ||
    (result.shortfall !== null && !shortfall) ||
    !missingEvidence ||
    !dataCoverage ||
    !limitations ||
    recruitment === null
  ) {
    throw new InvalidTransferAnalysisResultError(
      issues.length ? issues : ['result is invalid'],
    );
  }

  return {
    outcome,
    criteria,
    executiveSummary,
    tacticalAssessment,
    squadNeeds,
    recommendations,
    shortfall,
    missingEvidence,
    dataCoverage,
    limitations,
    ...(recruitment && { recruitment }),
  };
}

// --- Cross-field rules -------------------------------------------------------

function checkOutcome(
  outcome: TransferAnalysisResult['outcome'],
  criteria: TransferAnalysisCriteria | null,
  squadNeeds: SquadNeed[] | null,
  recommendations: TransferRecommendation[],
  shortfall: RecommendationShortfall | null,
  missingEvidence: string[] | null,
  issues: string[],
): void {
  if (outcome === 'insufficient_evidence') {
    if (recommendations.length > 0) {
      issues.push('an insufficient_evidence result must not recommend players');
    }

    // Players who were left out are no gap in the football evidence.
    const excluded = shortfall?.causes?.some((cause) =>
      ['already_at_club', 'on_loan_from_club', 'policy_exclusion'].includes(
        cause.code,
      ),
    );

    if (missingEvidence?.length === 0 && !excluded) {
      issues.push(
        'an insufficient_evidence result must identify missingEvidence',
      );
    }
  } else {
    if (recommendations.length === 0) {
      issues.push(
        'a recommendations result needs at least one recommendation; use insufficient_evidence otherwise',
      );
    }

    if (squadNeeds?.length === 0) {
      issues.push(
        'a recommendations result must identify at least one squad need',
      );
    }
  }

  if (!criteria) {
    return;
  }

  const requested = criteria.recommendationCount;
  const provided = recommendations.length;

  if (provided > requested) {
    issues.push(
      `recommendations has ${provided} entries but only ${requested} were requested`,
    );
  }

  if (provided < requested && shortfall === null) {
    issues.push(
      `shortfall must explain why ${provided} of ${requested} requested recommendations were provided`,
    );
  }

  if (provided >= requested && shortfall !== null) {
    issues.push(
      'shortfall must be null when every requested recommendation is provided',
    );
  }

  if (shortfall && provided < requested) {
    if (shortfall.requested !== requested) {
      issues.push(
        `shortfall.requested must be ${requested}, the requested recommendationCount`,
      );
    }

    if (shortfall.provided !== provided) {
      issues.push(
        `shortfall.provided must be ${provided}, the number of recommendations`,
      );
    }
  }
}

function checkRecommendations(
  recommendations: TransferRecommendation[],
  criteria: TransferAnalysisCriteria | null,
  squadNeeds: SquadNeed[] | null,
  ranked: boolean,
  issues: string[],
): void {
  unique(
    recommendations.map((item) => item.player.playerId),
    'recommendations',
    'player.playerId',
    issues,
  );

  const needPositions = squadNeeds?.map((need) => need.position) ?? null;
  const allRanked =
    ranked && recommendations.every((item) => item.ranking !== undefined);

  if (allRanked) {
    checkRankingOrder(recommendations, issues);
  }

  recommendations.forEach((item, index) => {
    const field = `recommendations[${index}]`;

    if (item.rank !== index + 1) {
      issues.push(
        `${field}.rank must be ${index + 1}: recommendations are listed in rank order`,
      );
    }

    if (!ranked && item.ranking) {
      issues.push(`${field}.ranking needs the recruitment summary`);
    }

    if (!item.ranking && item.recruitmentPreference) {
      issues.push(`${field}.recruitmentPreference needs a ranking`);
    }

    // Older results are in score order; the others by the ranking policy.
    if (
      !allRanked &&
      index > 0 &&
      item.suitability.score > recommendations[index - 1].suitability.score
    ) {
      issues.push(
        `${field}.suitability.score is higher than the recommendation ranked above it`,
      );
    }

    const lookup = scoringProfileFor(item.role.position);

    if (lookup.status === 'unsupported') {
      issues.push(
        `${field}.role.position "${item.role.position}" has no scoring profile: ${lookup.reason}`,
      );
    } else if (item.suitability.profileId !== lookup.profile.id) {
      issues.push(
        `${field}.suitability.profileId must be "${lookup.profile.id}", the profile for ${item.role.position}`,
      );
    }

    if (needPositions && !needPositions.includes(item.role.position)) {
      issues.push(
        `${field}.role.position "${item.role.position}" is not an identified squad need`,
      );
    }

    if (!criteria) {
      return;
    }

    if (
      criteria.positions &&
      !criteria.positions.includes(item.role.position)
    ) {
      issues.push(
        `${field}.role.position "${item.role.position}" is outside the requested positions`,
      );
    }

    if (
      item.mostRecentObservedClub.clubs.some(
        (club) => club.clubId === criteria.clubId,
      )
    ) {
      issues.push(
        `${field} is a player most recently observed at the target club`,
      );
    }

    if (
      criteria.recruitmentLeagueIds &&
      !criteria.recruitmentLeagueIds.includes(item.league.leagueId)
    ) {
      issues.push(
        `${field}.league.leagueId is outside the requested recruitment leagues`,
      );
    }

    if (item.competitiveContext) {
      checkContextSubjects(
        item.competitiveContext,
        item.mostRecentObservedClub,
        criteria,
        `${field}.competitiveContext`,
        issues,
      );
    }

    if (item.recruitmentPreference) {
      checkRecruitmentPreference(
        item.recruitmentPreference,
        {
          clubId: criteria.clubId,
          playerId: item.player.playerId,
          suitabilityScore: item.suitability.score,
          assessedOn: item.feasibility?.assessedOn,
        },
        `${field}.recruitmentPreference`,
        issues,
      );
    }

    if (item.feasibility) {
      checkFeasibility(
        item.feasibility,
        {
          policy: criteria.recruitmentPolicy,
          targetClubId: criteria.clubId,
          playerId: item.player.playerId,
          observedClub: item.mostRecentObservedClub,
          competitiveContext: item.competitiveContext,
          ranked,
          legacyTransferRules: usesLegacyTransferRules(item),
        },
        `${field}.feasibility`,
        issues,
      );
    }
  });
}

/** A version that is not known here is held to the current rules. */
function usesLegacyTransferRules({ ranking }: TransferRecommendation): boolean {
  return (
    !ranking ||
    rankingPolicyFeatures(ranking.policyId, ranking.policyVersion)
      ?.transferSequence === false
  );
}

/** The context must be about this request's club and this player's club. */
function checkContextSubjects(
  { season, targetClub, candidateClub }: RecommendationCompetitiveContext,
  observed: RecommendationObservedClub,
  criteria: TransferAnalysisCriteria,
  field: string,
  issues: string[],
): void {
  if (season !== criteria.season) {
    issues.push(`${field}.season must be the requested season`);
  }

  if (targetClub.club?.clubId !== criteria.clubId) {
    issues.push(`${field}.targetClub must be the requested club`);
  }

  if (
    criteria.leagueId !== null &&
    targetClub.league?.leagueId !== criteria.leagueId
  ) {
    issues.push(`${field}.targetClub must be read in the requested league`);
  }

  if (candidateClub.club?.clubId !== observed.club?.clubId) {
    issues.push(
      `${field}.candidateClub must be the most recent observed club, or null when that is ambiguous`,
    );
  }
}

// --- Tactical assessment -----------------------------------------------------

const TACTICAL_FIELDS = [
  'status',
  'summary',
  'formations',
  'matchesWithoutFormation',
  'characteristics',
  'limitations',
] as const;

function tactical(
  value: unknown,
  field: string,
  issues: string[],
): TacticalAssessment | null {
  const record = exactObject(value, field, TACTICAL_FIELDS, issues);

  if (!record) {
    return null;
  }

  const status = oneOf(
    record.status,
    `${field}.status`,
    ASSESSMENT_STATUSES,
    issues,
  );
  const summary = text(record.summary, `${field}.summary`, issues);
  const formations = list(
    record.formations,
    `${field}.formations`,
    0,
    TRANSFER_ANALYSIS_LIMITS.maxListEntries,
    issues,
    formation,
  );
  const matchesWithoutFormation = count(
    record.matchesWithoutFormation,
    `${field}.matchesWithoutFormation`,
    issues,
  );
  const characteristics = list(
    record.characteristics,
    `${field}.characteristics`,
    0,
    TRANSFER_ANALYSIS_LIMITS.maxListEntries,
    issues,
    observation,
  );
  const limitations = list(
    record.limitations,
    `${field}.limitations`,
    0,
    TRANSFER_ANALYSIS_LIMITS.maxListEntries,
    issues,
    observation,
  );

  if (status === 'assessed' && characteristics?.length === 0) {
    issues.push(
      `${field}.characteristics must not be empty when the team was assessed`,
    );
  }

  if (formations) {
    checkFormations(formations, `${field}.formations`, issues);
  }

  return status &&
    summary !== null &&
    formations &&
    matchesWithoutFormation !== null &&
    characteristics &&
    limitations
    ? {
        status,
        summary,
        formations,
        matchesWithoutFormation,
        characteristics,
        limitations,
      }
    : null;
}

const FORMATION_FIELDS = ['formation', 'matches', 'proportion'] as const;

function formation(
  value: unknown,
  field: string,
  issues: string[],
): FormationFrequency | null {
  const record = exactObject(value, field, FORMATION_FIELDS, issues);

  if (!record) {
    return null;
  }

  const name = text(record.formation, `${field}.formation`, issues);
  const matches = count(record.matches, `${field}.matches`, issues, 1);
  const proportion = boundedNumber(
    record.proportion,
    `${field}.proportion`,
    0,
    1,
    issues,
  );

  return name !== null && matches !== null && proportion !== null
    ? { formation: name, matches, proportion }
    : null;
}

/** Proportions are of the matches with a formation, most frequent first. */
function checkFormations(
  formations: FormationFrequency[],
  field: string,
  issues: string[],
): void {
  unique(
    formations.map((item) => item.formation),
    field,
    'formation',
    issues,
  );

  const matchesWithFormation = formations.reduce(
    (sum, item) => sum + item.matches,
    0,
  );

  formations.forEach((item, index) => {
    if (index > 0 && item.matches > formations[index - 1].matches) {
      issues.push(`${field} must be ordered most frequent first`);
    }

    if (
      Math.abs(item.proportion - item.matches / matchesWithFormation) >
      TRANSFER_ANALYSIS_LIMITS.proportionTolerance
    ) {
      issues.push(
        `${field}[${index}].proportion must be matches / matches with a formation (${matchesWithFormation})`,
      );
    }
  });
}

const OBSERVATION_FIELDS = ['statement', 'evidence'] as const;

function observation(
  value: unknown,
  field: string,
  issues: string[],
): TacticalObservation | null {
  const record = exactObject(value, field, OBSERVATION_FIELDS, issues);

  if (!record) {
    return null;
  }

  const statement = text(record.statement, `${field}.statement`, issues);
  const evidence = evidenceList(record.evidence, `${field}.evidence`, issues);

  return statement !== null && evidence ? { statement, evidence } : null;
}

// --- Squad needs -------------------------------------------------------------

const SQUAD_NEED_FIELDS = [
  'position',
  'priority',
  'rationale',
  'evidence',
] as const;

function squadNeed(
  value: unknown,
  field: string,
  issues: string[],
): SquadNeed | null {
  const record = exactObject(value, field, SQUAD_NEED_FIELDS, issues);

  if (!record) {
    return null;
  }

  const position = oneOf(
    record.position,
    `${field}.position`,
    OBSERVED_POSITIONS,
    issues,
  );
  const priority = oneOf(
    record.priority,
    `${field}.priority`,
    PRIORITIES,
    issues,
  );
  const rationale = text(record.rationale, `${field}.rationale`, issues);
  const evidence = evidenceList(record.evidence, `${field}.evidence`, issues);

  return position && priority && rationale !== null && evidence
    ? { position, priority, rationale, evidence }
    : null;
}

// --- Evidence ----------------------------------------------------------------

export const EVIDENCE_KINDS = [
  'team_metric',
  'formation',
  'position_usage',
  'player_metric',
] as const satisfies readonly AnalysisEvidence['kind'][];

const EVIDENCE_FIELDS = {
  team_metric: ['kind', 'metric', 'measure', 'value', 'coverage'],
  formation: ['kind', 'formation', 'matches', 'matchesWithFormation'],
  position_usage: [
    'kind',
    'position',
    'totalStarts',
    'distinctPlayers',
    'matchesWithStarter',
    'clubMatches',
  ],
  player_metric: ['kind', 'playerId', 'statistic'],
} as const satisfies Record<AnalysisEvidence['kind'], readonly string[]>;

export const POSITIONS_OR_UNKNOWN = [
  ...OBSERVED_POSITIONS,
  UNKNOWN_POSITION,
] as const;

/** At least one item: a claim without evidence is not accepted. */
function evidenceList(
  value: unknown,
  field: string,
  issues: string[],
): AnalysisEvidence[] | null {
  return list(
    value,
    field,
    1,
    TRANSFER_ANALYSIS_LIMITS.maxEvidenceItems,
    issues,
    evidence,
  );
}

function evidence(
  value: unknown,
  field: string,
  issues: string[],
): AnalysisEvidence | null {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    issues.push(`${field} must be an object with a kind`);
    return null;
  }

  const kind = oneOf(value.kind, `${field}.kind`, EVIDENCE_KINDS, issues);

  if (!kind) {
    return null;
  }

  const record = exactObject(value, field, EVIDENCE_FIELDS[kind], issues);

  if (!record) {
    return null;
  }

  switch (kind) {
    case 'team_metric':
      return teamMetricEvidence(record, field, issues);
    case 'formation': {
      const name = text(record.formation, `${field}.formation`, issues);
      const matches = count(record.matches, `${field}.matches`, issues, 1);
      const withFormation = count(
        record.matchesWithFormation,
        `${field}.matchesWithFormation`,
        issues,
      );

      if (
        matches !== null &&
        withFormation !== null &&
        matches > withFormation
      ) {
        issues.push(`${field}.matches exceeds matchesWithFormation`);
        return null;
      }

      return name !== null && matches !== null && withFormation !== null
        ? {
            kind,
            formation: name,
            matches,
            matchesWithFormation: withFormation,
          }
        : null;
    }
    case 'position_usage': {
      const position = oneOf(
        record.position,
        `${field}.position`,
        POSITIONS_OR_UNKNOWN,
        issues,
      );
      const totalStarts = count(
        record.totalStarts,
        `${field}.totalStarts`,
        issues,
      );
      const distinctPlayers = count(
        record.distinctPlayers,
        `${field}.distinctPlayers`,
        issues,
      );
      const matchesWithStarter = count(
        record.matchesWithStarter,
        `${field}.matchesWithStarter`,
        issues,
      );
      const clubMatches = count(
        record.clubMatches,
        `${field}.clubMatches`,
        issues,
      );

      if (
        totalStarts === null ||
        distinctPlayers === null ||
        matchesWithStarter === null ||
        clubMatches === null ||
        !position
      ) {
        return null;
      }

      if (
        distinctPlayers > totalStarts ||
        matchesWithStarter > totalStarts ||
        matchesWithStarter > clubMatches
      ) {
        issues.push(
          `${field} counts are inconsistent: distinctPlayers and matchesWithStarter cannot exceed totalStarts, nor matchesWithStarter clubMatches`,
        );
        return null;
      }

      return {
        kind,
        position,
        totalStarts,
        distinctPlayers,
        matchesWithStarter,
        clubMatches,
      };
    }
    case 'player_metric': {
      const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
      const statistic = performanceStatistic(
        record.statistic,
        `${field}.statistic`,
        issues,
      );

      return playerId !== null && statistic
        ? { kind, playerId, statistic }
        : null;
    }
  }
}

const TEAM_COVERAGE_FIELDS = [
  'matchesWithData',
  'matchesMissingMetric',
  'matchesWithoutAdvancedStatistics',
] as const;

/** Checks a team metric id, and that the measure exists for its method. */
export function teamMetricReference(
  record: Record<'metric' | 'measure', unknown>,
  field: string,
  issues: string[],
): { method: TeamMetricMethod | null; measure: TeamMetricMeasure | null } {
  const method =
    typeof record.metric === 'string' ? teamMetricMethod(record.metric) : null;

  if (!method) {
    issues.push(
      `${field}.metric must be a team metric id as category.metric, not ${quoteRejected(record.metric)} (e.g. "passing.passAccuracy", "defending.ppda")`,
    );
  }

  const measure = oneOf(
    record.measure,
    `${field}.measure`,
    TEAM_METRIC_MEASURES,
    issues,
  );

  if (method && measure && (method === 'sum') === (measure === 'value')) {
    issues.push(
      `${field}.measure must be ${method === 'sum' ? '"total" or "per_match"' : '"value"'} for a ${method} metric`,
    );
  }

  return { method, measure };
}

function teamMetricEvidence(
  record: Record<(typeof EVIDENCE_FIELDS)['team_metric'][number], unknown>,
  field: string,
  issues: string[],
): AnalysisEvidence | null {
  const { method, measure } = teamMetricReference(record, field, issues);
  const value = nullableNumber(record.value, `${field}.value`, issues);
  const coverageRecord = exactObject(
    record.coverage,
    `${field}.coverage`,
    TEAM_COVERAGE_FIELDS,
    issues,
  );
  const coverage: TeamMetricCoverage | null = coverageRecord
    ? countsOf(
        coverageRecord,
        `${field}.coverage`,
        TEAM_COVERAGE_FIELDS,
        issues,
      )
    : null;

  if (coverage && value !== undefined) {
    if (coverage.matchesWithData === 0 && value !== null) {
      issues.push(
        `${field}.value must be null: no match reported ${String(record.metric)} (missing evidence is not zero)`,
      );
    }

    if (method === 'sum' && coverage.matchesWithData > 0 && value === null) {
      issues.push(
        `${field}.value must not be null: ${coverage.matchesWithData} matches reported it`,
      );
    }
  }

  return method && measure && value !== undefined && coverage
    ? {
        kind: 'team_metric',
        metric: record.metric as string,
        measure,
        value,
        coverage,
      }
    : null;
}

/** The aggregation method of a `category.metric` team metric id. */
export function teamMetricMethod(id: string): TeamMetricMethod | null {
  const parts = id.split('.');

  if (parts.length !== 2 || !Object.hasOwn(TEAM_TACTICAL_METRICS, parts[0])) {
    return null;
  }

  const category: Readonly<Record<string, TeamMetricDefinition>> =
    TEAM_TACTICAL_METRICS[parts[0] as keyof typeof TEAM_TACTICAL_METRICS];

  return Object.hasOwn(category, parts[1]) ? category[parts[1]].method : null;
}

// --- Performance statistics --------------------------------------------------

const STATISTIC_FIELDS = ['metric', 'unit', 'value', 'coverage'] as const;

const METRIC_COVERAGE_FIELDS = [
  'matchesWithData',
  'matchesWithMinutes',
  'minutesWithData',
  'minutesBasis',
] as const;

const MINUTES_BASES = [
  'minutes_played',
  'advanced_minutes_played',
] as const satisfies readonly MinutesBasis[];

function performanceStatistic(
  value: unknown,
  field: string,
  issues: string[],
): PerformanceStatistic | null {
  const record = exactObject(value, field, STATISTIC_FIELDS, issues);

  if (!record) {
    return null;
  }

  const definition =
    typeof record.metric === 'string'
      ? findCandidateMetric(record.metric)
      : undefined;

  if (!definition) {
    issues.push(
      `${field}.metric must be a supported metric id (e.g. "goals.per90", "passAccuracy", "minutesPlayed")`,
    );
    return null;
  }

  const unit = performanceMetricUnitOf(definition);

  if (record.unit !== unit) {
    issues.push(`${field}.unit must be "${unit}" for ${definition.id}`);
  }

  const metricValue = nullableNumber(record.value, `${field}.value`, issues);

  if (typeof metricValue === 'number') {
    const max =
      unit === 'percentage' ? 100 : TRANSFER_ANALYSIS_LIMITS.maxAbsoluteValue;

    if (metricValue < 0 || metricValue > max) {
      issues.push(`${field}.value must be from 0 to ${max}`);
    }
  }

  if (definition.coverage === null) {
    if (record.coverage !== null) {
      issues.push(
        `${field}.coverage must be null: ${definition.id} is an appearance metric`,
      );
    }

    if (definition.id !== 'minutesPlayed' && metricValue === null) {
      issues.push(
        `${field}.value must not be null: ${definition.id} is always reported`,
      );
    }

    return metricValue !== undefined && record.unit === unit
      ? { metric: definition.id, unit, value: metricValue, coverage: null }
      : null;
  }

  const coverage = metricCoverage(record.coverage, `${field}.coverage`, issues);

  if (!coverage || metricValue === undefined) {
    return null;
  }

  if (coverage.minutesBasis !== definition.coverage.minutesBasis) {
    issues.push(
      `${field}.coverage.minutesBasis must be "${definition.coverage.minutesBasis}" for ${definition.id}`,
    );
  }

  // The appearances the value is based on: per-90-eligible ones for per-90.
  const basedOn =
    definition.kind === 'per90'
      ? coverage.matchesWithMinutes
      : coverage.matchesWithData;

  if (basedOn === 0 && metricValue !== null) {
    issues.push(
      `${field}.value must be null: no appearance reported ${definition.id} (missing evidence is not zero)`,
    );
  }

  // A weighted average may be null with data, when the total weight is zero.
  if (
    basedOn > 0 &&
    metricValue === null &&
    definition.kind !== 'weighted_average'
  ) {
    issues.push(
      `${field}.value must not be null: ${basedOn} appearances reported ${definition.id}`,
    );
  }

  return record.unit === unit
    ? { metric: definition.id, unit, value: metricValue, coverage }
    : null;
}

function metricCoverage(
  value: unknown,
  field: string,
  issues: string[],
): MetricCoverage | null {
  const record = exactObject(value, field, METRIC_COVERAGE_FIELDS, issues);

  if (!record) {
    return null;
  }

  const counts = countsOf(
    record,
    field,
    ['matchesWithData', 'matchesWithMinutes', 'minutesWithData'] as const,
    issues,
  );
  const minutesBasis = oneOf(
    record.minutesBasis,
    `${field}.minutesBasis`,
    MINUTES_BASES,
    issues,
  );

  if (!counts || !minutesBasis) {
    return null;
  }

  if (counts.matchesWithMinutes > counts.matchesWithData) {
    issues.push(`${field}.matchesWithMinutes exceeds matchesWithData`);
    return null;
  }

  if (counts.matchesWithMinutes > 0 !== counts.minutesWithData > 0) {
    issues.push(
      `${field}.minutesWithData must be positive exactly when matchesWithMinutes is`,
    );
    return null;
  }

  return { ...counts, minutesBasis };
}

// --- Recommendations ---------------------------------------------------------

const RECOMMENDATION_FIELDS = [
  'rank',
  'player',
  'mostRecentObservedClub',
  'league',
  'observedPositions',
  'role',
  'suitability',
  'evidenceConfidence',
  'statistics',
  'explanation',
  'strengths',
  'risks',
  'uncertainties',
] as const;

function recommendation(
  value: unknown,
  field: string,
  issues: string[],
): TransferRecommendation | null {
  // Each is absent from results stored before it existed.
  const record = exactObject(
    value,
    field,
    withPresent(value, RECOMMENDATION_FIELDS, [
      'competitiveContext',
      'feasibility',
      'ranking',
      'recruitmentPreference',
    ] as const),
    issues,
  );

  if (!record) {
    return null;
  }

  const rank = count(record.rank, `${field}.rank`, issues, 1);
  const player = idAndName(
    record.player,
    `${field}.player`,
    'playerId',
    issues,
  );
  const club = observedClub(
    record.mostRecentObservedClub,
    `${field}.mostRecentObservedClub`,
    issues,
  );
  const league = idAndName(
    record.league,
    `${field}.league`,
    'leagueId',
    issues,
  );
  const positions = observedPositions(
    record.observedPositions,
    `${field}.observedPositions`,
    issues,
  );
  const role = recruitmentRole(record.role, `${field}.role`, issues);
  const statistics = list(
    record.statistics,
    `${field}.statistics`,
    1,
    TRANSFER_ANALYSIS_LIMITS.maxStatistics,
    issues,
    performanceStatistic,
  );
  const suitability = suitabilityAssessment(
    record.suitability,
    `${field}.suitability`,
    statistics,
    issues,
  );
  const confidence = evidenceConfidence(
    record.evidenceConfidence,
    `${field}.evidenceConfidence`,
    issues,
  );
  const explanation = text(record.explanation, `${field}.explanation`, issues);
  const strengths = textList(record.strengths, `${field}.strengths`, 1, issues);
  const risks = textList(record.risks, `${field}.risks`, 0, issues);
  const uncertainties = textList(
    record.uncertainties,
    `${field}.uncertainties`,
    0,
    issues,
  );
  const context = Object.hasOwn(record, 'competitiveContext')
    ? competitiveContext(
        record.competitiveContext,
        `${field}.competitiveContext`,
        issues,
      )
    : undefined;
  const feasibility = Object.hasOwn(record, 'feasibility')
    ? transferFeasibility(record.feasibility, `${field}.feasibility`, issues)
    : undefined;

  const ranking = Object.hasOwn(record, 'ranking')
    ? recommendationRanking(record.ranking, `${field}.ranking`, issues)
    : undefined;
  const preference = Object.hasOwn(record, 'recruitmentPreference')
    ? recruitmentPreference(
        record.recruitmentPreference,
        `${field}.recruitmentPreference`,
        issues,
      )
    : undefined;

  if (statistics) {
    unique(
      statistics.map((item) => item.metric),
      `${field}.statistics`,
      'metric',
      issues,
    );
  }

  return rank !== null &&
    player &&
    club &&
    league &&
    positions &&
    role &&
    suitability &&
    confidence &&
    statistics &&
    explanation !== null &&
    strengths &&
    risks &&
    uncertainties &&
    context !== null &&
    feasibility !== null &&
    ranking !== null &&
    preference !== null
    ? {
        rank,
        player: { playerId: player.playerId, name: player.name },
        mostRecentObservedClub: club,
        league: { leagueId: league.leagueId, name: league.name },
        observedPositions: positions,
        role,
        suitability,
        evidenceConfidence: confidence,
        statistics,
        explanation,
        strengths,
        risks,
        uncertainties,
        ...(context && { competitiveContext: context }),
        ...(feasibility && { feasibility }),
        ...(ranking && { ranking }),
        ...(preference && { recruitmentPreference: preference }),
      }
    : null;
}

// --- Competitive context -----------------------------------------------------

const COMPETITIVE_CONTEXT_FIELDS = [
  'basis',
  'season',
  'evidenceAvailability',
  'targetClub',
  'candidateClub',
  'comparison',
  'sportingBarrier',
  'limitations',
] as const;

function competitiveContext(
  value: unknown,
  field: string,
  issues: string[],
): RecommendationCompetitiveContext | null {
  const record = exactObject(value, field, COMPETITIVE_CONTEXT_FIELDS, issues);

  if (!record) {
    return null;
  }

  const basis = oneOf(
    record.basis,
    `${field}.basis`,
    ['calculated_from_results'] as const,
    issues,
  );
  const season = requiredId(record.season, `${field}.season`, issues);
  const availability = oneOf(
    record.evidenceAvailability,
    `${field}.evidenceAvailability`,
    COMPETITIVE_EVIDENCE_AVAILABILITIES,
    issues,
  );
  const targetClub = clubCompetitiveEvidence(
    record.targetClub,
    `${field}.targetClub`,
    issues,
  );
  const candidateClub = clubCompetitiveEvidence(
    record.candidateClub,
    `${field}.candidateClub`,
    issues,
  );
  const comparison = competitiveComparison(
    record.comparison,
    `${field}.comparison`,
    issues,
  );
  const sportingBarrier = barrier(
    record.sportingBarrier,
    `${field}.sportingBarrier`,
    issues,
  );
  const limitations = textList(
    record.limitations,
    `${field}.limitations`,
    1,
    issues,
  );

  if (
    !basis ||
    season === null ||
    !availability ||
    !targetClub ||
    !candidateClub ||
    !comparison ||
    !sportingBarrier ||
    !limitations
  ) {
    return null;
  }

  if (availability !== evidenceAvailability(targetClub, candidateClub)) {
    issues.push(
      `${field}.evidenceAvailability does not match the status of the clubs`,
    );
  }

  checkComparison(targetClub, candidateClub, comparison, field, issues);

  const expected =
    comparison.kind !== 'same_league'
      ? 'not_assessed'
      : comparison.performance === 'target_lower'
        ? 'possible'
        : 'not_indicated';

  if (sportingBarrier.status !== expected) {
    issues.push(
      `${field}.sportingBarrier.status must be "${expected}" for this comparison`,
    );
  }

  return {
    basis,
    season,
    evidenceAvailability: availability,
    targetClub,
    candidateClub,
    comparison,
    sportingBarrier,
    limitations,
  };
}

/** A comparison may claim only what the two standings show. */
function checkComparison(
  target: ClubCompetitiveEvidence,
  candidate: ClubCompetitiveEvidence,
  comparison: CompetitiveComparison,
  field: string,
  issues: string[],
): void {
  const bothStanding = target.standing !== null && candidate.standing !== null;
  const sameLeague = target.league?.leagueId === candidate.league?.leagueId;
  const bothAvailable =
    target.status === 'available' && candidate.status === 'available';
  const expected = !bothStanding
    ? 'not_compared'
    : !sameLeague
      ? 'cross_league'
      : bothAvailable
        ? 'same_league'
        : 'not_compared';

  if (comparison.kind !== expected) {
    issues.push(
      `${field}.comparison.kind must be "${expected}" for these clubs`,
    );
    return;
  }

  if (
    comparison.kind !== 'same_league' ||
    !target.standing ||
    !candidate.standing
  ) {
    return;
  }

  const differences = compareStandings(target.standing, candidate.standing);

  for (const key of [
    'performance',
    'positionDifference',
    'pointsPerGameDifference',
  ] as const) {
    if (comparison[key] !== differences[key]) {
      issues.push(
        `${field}.comparison.${key} must be ${JSON.stringify(differences[key])}, as the standings show`,
      );
    }
  }
}

const CLUB_COMPETITIVE_EVIDENCE_FIELDS = [
  'status',
  'reason',
  'club',
  'league',
  'standing',
  'coverage',
] as const;

function clubCompetitiveEvidence(
  value: unknown,
  field: string,
  issues: string[],
): ClubCompetitiveEvidence | null {
  const record = exactObject(
    value,
    field,
    CLUB_COMPETITIVE_EVIDENCE_FIELDS,
    issues,
  );

  if (!record) {
    return null;
  }

  // Each part is null when absent and undefined when invalid.
  const optional = <T>(
    part: unknown,
    read: (part: unknown) => T | null,
  ): T | null | undefined => (part === null ? null : (read(part) ?? undefined));
  const status = oneOf(
    record.status,
    `${field}.status`,
    COMPETITIVE_EVIDENCE_STATUSES,
    issues,
  );
  const reason = optional(record.reason, (part) =>
    oneOf(part, `${field}.reason`, COMPETITIVE_EVIDENCE_GAPS, issues),
  );
  const club = optional(record.club, (part) =>
    idAndName(part, `${field}.club`, 'clubId', issues),
  );
  const league = optional(record.league, (part) =>
    contextLeague(part, `${field}.league`, issues),
  );
  const standing = optional(record.standing, (part) =>
    clubStanding(part, `${field}.standing`, issues),
  );
  const coverage = optional(record.coverage, (part) =>
    leagueResultsEvidence(part, `${field}.coverage`, issues),
  );

  if (
    !status ||
    reason === undefined ||
    club === undefined ||
    league === undefined ||
    standing === undefined ||
    coverage === undefined
  ) {
    return null;
  }

  const unavailable = status === 'unavailable';
  const unresolved =
    reason === 'ambiguous_club' || reason === 'ambiguous_league';
  const problems = [
    (reason !== null) !== unavailable &&
      'reason must be set exactly when the evidence is unavailable',
    (standing === null) !== unavailable &&
      'standing must be null exactly when the evidence is unavailable',
    (club === null) !== (reason === 'ambiguous_club') &&
      'club must be null exactly when it is ambiguous',
    (league === null) !== unresolved &&
      'league must be null exactly when the club or league is ambiguous',
    (coverage !== null) !==
      (!unavailable || reason === 'club_not_in_results') &&
      "coverage must be set exactly when the league's results are stored",
  ].filter((problem) => problem !== false);

  if (problems.length > 0) {
    issues.push(...problems.map((problem) => `${field}: ${problem}`));
    return null;
  }

  return { status, reason, club, league, standing, coverage };
}

function contextLeague(
  value: unknown,
  field: string,
  issues: string[],
): ClubCompetitiveEvidence['league'] {
  const record = exactObject(
    value,
    field,
    ['leagueId', 'name'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const leagueId = requiredId(record.leagueId, `${field}.leagueId`, issues);
  const name =
    record.name === null ? null : text(record.name, `${field}.name`, issues);

  return leagueId === null || (record.name !== null && name === null)
    ? null
    : { leagueId, name };
}

const STANDING_COUNT_FIELDS = [
  'position',
  'clubsInStandings',
  'played',
  'won',
  'drawn',
  'lost',
  'points',
  'pointsBehindLeader',
  'matchesBehindMostPlayed',
] as const;

const STANDING_FIELDS = [
  ...STANDING_COUNT_FIELDS,
  'sharesPosition',
  'pointsPerGame',
  'goalDifference',
] as const;

function clubStanding(
  value: unknown,
  field: string,
  issues: string[],
): ClubStandingEvidence | null {
  const record = exactObject(value, field, STANDING_FIELDS, issues);

  if (!record) {
    return null;
  }

  const { maxCount } = TRANSFER_ANALYSIS_LIMITS;
  const counts = countsOf(record, field, STANDING_COUNT_FIELDS, issues);
  const goalDifference = boundedInteger(
    record.goalDifference,
    `${field}.goalDifference`,
    -maxCount,
    maxCount,
    issues,
  );
  const pointsPerGame = boundedNumber(
    record.pointsPerGame,
    `${field}.pointsPerGame`,
    0,
    3,
    issues,
  );
  const { sharesPosition } = record;

  if (typeof sharesPosition !== 'boolean') {
    issues.push(`${field}.sharesPosition must be a boolean`);
    return null;
  }

  if (!counts || goalDifference === null || pointsPerGame === null) {
    return null;
  }

  const { position, clubsInStandings, played, won, drawn, lost, points } =
    counts;

  if (position < 1 || position > clubsInStandings) {
    issues.push(`${field}.position must be from 1 to clubsInStandings`);
    return null;
  }

  if (
    played < 1 ||
    won + drawn + lost !== played ||
    points !== won * 3 + drawn ||
    Math.round((points / played) * 100) / 100 !== pointsPerGame
  ) {
    issues.push(
      `${field}: played, points and pointsPerGame must follow from the matches won, drawn and lost`,
    );
    return null;
  }

  return { ...counts, sharesPosition, pointsPerGame, goalDifference };
}

const LEAGUE_RESULTS_FIELDS = [
  'resultsCounted',
  'finishedMatchesExcluded',
  'earliestResultDate',
  'latestResultDate',
  'fetchedDate',
] as const;

function leagueResultsEvidence(
  value: unknown,
  field: string,
  issues: string[],
): LeagueResultsEvidence | null {
  const record = exactObject(value, field, LEAGUE_RESULTS_FIELDS, issues);

  if (!record) {
    return null;
  }

  const counts = countsOf(
    record,
    field,
    ['resultsCounted', 'finishedMatchesExcluded'] as const,
    issues,
  );
  const fetchedDate = isoDate(
    record.fetchedDate,
    `${field}.fetchedDate`,
    issues,
  );
  const [earliestResultDate, latestResultDate] = (
    ['earliestResultDate', 'latestResultDate'] as const
  ).map((key) =>
    record[key] === null
      ? null
      : isoDate(record[key], `${field}.${key}`, issues),
  );

  if (!counts || fetchedDate === null) {
    return null;
  }

  // Also catches a date that isoDate rejected.
  if (
    counts.resultsCounted > 0 !== (earliestResultDate !== null) ||
    counts.resultsCounted > 0 !== (latestResultDate !== null) ||
    (earliestResultDate !== null &&
      latestResultDate !== null &&
      earliestResultDate > latestResultDate)
  ) {
    issues.push(
      `${field}: result dates must be in order, and set exactly when results are counted`,
    );
    return null;
  }

  return { ...counts, earliestResultDate, latestResultDate, fetchedDate };
}

function competitiveComparison(
  value: unknown,
  field: string,
  issues: string[],
): CompetitiveComparison | null {
  const sameLeague =
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'same_league';

  if (!sameLeague) {
    const record = exactObject(
      value,
      field,
      ['kind', 'summary'] as const,
      issues,
    );

    if (!record) {
      return null;
    }

    const kind = oneOf(
      record.kind,
      `${field}.kind`,
      COMPETITIVE_COMPARISON_KINDS,
      issues,
    );
    const summary = text(record.summary, `${field}.summary`, issues);

    return kind && kind !== 'same_league' && summary !== null
      ? { kind, summary }
      : null;
  }

  const record = exactObject(
    value,
    field,
    [
      'kind',
      'performance',
      'positionDifference',
      'pointsPerGameDifference',
      'summary',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const { maxCount } = TRANSFER_ANALYSIS_LIMITS;
  const performance = oneOf(
    record.performance,
    `${field}.performance`,
    RELATIVE_PERFORMANCES,
    issues,
  );
  const positionDifference = boundedInteger(
    record.positionDifference,
    `${field}.positionDifference`,
    -maxCount,
    maxCount,
    issues,
  );
  const pointsPerGameDifference = boundedNumber(
    record.pointsPerGameDifference,
    `${field}.pointsPerGameDifference`,
    -3,
    3,
    issues,
  );
  const summary = text(record.summary, `${field}.summary`, issues);

  return performance &&
    positionDifference !== null &&
    pointsPerGameDifference !== null &&
    summary !== null
    ? {
        kind: 'same_league',
        performance,
        positionDifference,
        pointsPerGameDifference,
        summary,
      }
    : null;
}

function barrier(
  value: unknown,
  field: string,
  issues: string[],
): SportingBarrier | null {
  const record = exactObject(
    value,
    field,
    ['status', 'statement'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const status = oneOf(
    record.status,
    `${field}.status`,
    SPORTING_BARRIER_STATUSES,
    issues,
  );
  const statement = text(record.statement, `${field}.statement`, issues);

  return status && statement !== null ? { status, statement } : null;
}

function idAndName<Id extends string>(
  value: unknown,
  field: string,
  idField: Id,
  issues: string[],
): (Record<Id, string> & { name: string }) | null {
  const record = exactObject(value, field, [idField, 'name'] as const, issues);

  if (!record) {
    return null;
  }

  const id = requiredId(record[idField], `${field}.${idField}`, issues);
  const name = text(record.name, `${field}.name`, issues);

  return id !== null && name !== null
    ? ({ [idField]: id, name } as Record<Id, string> & { name: string })
    : null;
}

const OBSERVED_CLUB_FIELDS = [
  'status',
  'club',
  'clubs',
  'lastAppearanceDate',
] as const;

function observedClub(
  value: unknown,
  field: string,
  issues: string[],
): RecommendationObservedClub | null {
  const record = exactObject(value, field, OBSERVED_CLUB_FIELDS, issues);

  if (!record) {
    return null;
  }

  const clubReference = (item: unknown, itemField: string) =>
    idAndName(item, itemField, 'clubId', issues);
  const status = oneOf(
    record.status,
    `${field}.status`,
    ['observed', 'ambiguous'] as const,
    issues,
  );
  const club: ObservedClubReference | null =
    record.club === null ? null : clubReference(record.club, `${field}.club`);
  const clubs = list(
    record.clubs,
    `${field}.clubs`,
    1,
    TRANSFER_ANALYSIS_LIMITS.maxObservedClubs,
    issues,
    (item, itemField) => clubReference(item, itemField),
  );
  const lastAppearanceDate = isoDate(
    record.lastAppearanceDate,
    `${field}.lastAppearanceDate`,
    issues,
  );

  if (!status || !clubs || lastAppearanceDate === null) {
    return null;
  }

  unique(
    clubs.map((item) => item.clubId),
    `${field}.clubs`,
    'clubId',
    issues,
  );

  if (status === 'observed') {
    if (!club || clubs.length !== 1 || clubs[0].clubId !== club.clubId) {
      issues.push(
        `${field}: an observed club must be set and be the only entry of clubs`,
      );
      return null;
    }
  } else if (record.club !== null || clubs.length < 2) {
    issues.push(
      `${field}: ambiguous club evidence must have club null and at least two clubs`,
    );
    return null;
  }

  return { status, club, clubs, lastAppearanceDate };
}

const OBSERVED_POSITIONS_FIELDS = [
  'lineupStarts',
  'primary',
  'secondary',
] as const;

function observedPositions(
  value: unknown,
  field: string,
  issues: string[],
): RecommendationObservedPositions | null {
  const record = exactObject(value, field, OBSERVED_POSITIONS_FIELDS, issues);

  if (!record) {
    return null;
  }

  const lineupStarts = count(
    record.lineupStarts,
    `${field}.lineupStarts`,
    issues,
  );
  const primary =
    record.primary === null
      ? null
      : oneOf(record.primary, `${field}.primary`, OBSERVED_POSITIONS, issues);
  const secondary = list(
    record.secondary,
    `${field}.secondary`,
    0,
    OBSERVED_POSITIONS.length,
    issues,
    (item, itemField) => oneOf(item, itemField, OBSERVED_POSITIONS, issues),
  );

  if (
    lineupStarts === null ||
    (record.primary !== null && primary === null) ||
    !secondary
  ) {
    return null;
  }

  unique(secondary, `${field}.secondary`, 'position', issues);

  // Starts may all have unknown positions, but secondary needs a primary.
  if (primary === null && secondary.length > 0) {
    issues.push(`${field}.secondary must be empty without a primary position`);
    return null;
  }

  if (primary !== null && lineupStarts === 0) {
    issues.push(`${field}.primary must be null without line-up starts`);
    return null;
  }

  if (primary !== null && secondary.includes(primary)) {
    issues.push(`${field}.secondary must not repeat the primary position`);
    return null;
  }

  return { lineupStarts, primary, secondary };
}

export function recruitmentRole(
  value: unknown,
  field: string,
  issues: string[],
): TransferRecommendation['role'] | null {
  const record = exactObject(
    value,
    field,
    ['position', 'description'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const position = oneOf(
    record.position,
    `${field}.position`,
    OBSERVED_POSITIONS,
    issues,
  );
  const description = text(record.description, `${field}.description`, issues);

  return position && description !== null ? { position, description } : null;
}

const SUITABILITY_FIELDS = [
  'profileId',
  'profileVersion',
  'score',
  'breakdown',
] as const;

const SUITABILITY_COMPONENT_FIELDS = [
  'criterion',
  'status',
  'score',
  'weight',
  'metrics',
] as const;

/**
 * Checks a suitability assessment against the scoring profile it names
 * (scoring/suitability-profiles.ts). Nothing in it may be chosen by the LLM:
 *
 * - the criteria and weights must be the profile's, in its order;
 * - each metric component must be scored exactly when its statistic meets
 *   the profile's evidence requirement, with the score the profile's
 *   normalisation gives that statistic;
 * - required components must be scored, and enough of the profile's weight;
 * - the score must be the weighted sum of the scored components, with no
 *   credit for unavailable ones.
 *
 * Positional fit cannot be recomputed here (the result carries no start
 * counts); it is checked for range and status only.
 */
function suitabilityAssessment(
  value: unknown,
  field: string,
  statistics: readonly PerformanceStatistic[] | null,
  issues: string[],
): SuitabilityAssessment | null {
  const record = exactObject(value, field, SUITABILITY_FIELDS, issues);

  if (!record) {
    return null;
  }

  const profileId = requiredId(record.profileId, `${field}.profileId`, issues);
  const profileVersion = requiredId(
    record.profileVersion,
    `${field}.profileVersion`,
    issues,
  );
  const score = boundedNumber(record.score, `${field}.score`, 0, 100, issues);
  const statisticMetrics = statistics?.map((item) => item.metric) ?? null;
  const breakdown = list(
    record.breakdown,
    `${field}.breakdown`,
    1,
    TRANSFER_ANALYSIS_LIMITS.maxBreakdownComponents,
    issues,
    (item, itemField) =>
      suitabilityComponent(item, itemField, statisticMetrics, issues),
  );

  if (profileId === null || profileVersion === null) {
    return null;
  }

  const profile = findScoringProfile(profileId, profileVersion);

  if (!profile) {
    issues.push(
      `${field} names unknown scoring profile "${profileId}" version "${profileVersion}"`,
    );
    return null;
  }

  if (score === null || !breakdown) {
    return null;
  }

  if (
    breakdown.length !== profile.components.length ||
    breakdown.some(
      (item, index) =>
        item.criterion !== criterionOf(profile.components[index]) ||
        Math.abs(item.weight - profile.components[index].weight) >
          TRANSFER_ANALYSIS_LIMITS.weightTolerance,
    )
  ) {
    issues.push(
      `${field}.breakdown criteria and weights must be those of profile "${profile.id}" ${profile.version}: ${profile.components
        .map((item) => `${criterionOf(item)} ${item.weight}`)
        .join(', ')}`,
    );
    return null;
  }

  const before = issues.length;

  profile.components.forEach((component, index) => {
    checkComponent(
      component,
      breakdown[index],
      statistics,
      `${field}.breakdown[${index}]`,
      issues,
    );
  });

  const scoredWeight = breakdown
    .filter((item) => item.status === 'scored')
    .reduce((sum, item) => sum + item.weight, 0);

  if (
    scoredWeight + TRANSFER_ANALYSIS_LIMITS.weightTolerance <
    profile.minScoredWeight
  ) {
    issues.push(
      `${field}: only ${Math.round(scoredWeight * 100)}% of the profile weight is scored; at least ${Math.round(profile.minScoredWeight * 100)}% is needed to recommend`,
    );
  }

  const weighted = roundScore(
    breakdown.reduce(
      (sum, item) =>
        item.score === null ? sum : sum + item.weight * item.score,
      0,
    ),
  );

  if (Math.abs(score - weighted) > TRANSFER_ANALYSIS_LIMITS.scoreTolerance) {
    issues.push(
      `${field}.score must be the weighted sum of its scored components (${weighted})`,
    );
  }

  return issues.length === before
    ? { profileId, profileVersion, score, breakdown }
    : null;
}

function checkComponent(
  component: ScoringComponent,
  item: SuitabilityComponent,
  statistics: readonly PerformanceStatistic[] | null,
  field: string,
  issues: string[],
): void {
  if (component.required && item.status !== 'scored') {
    issues.push(
      `${field} (${item.criterion}) is required by the profile; a candidate without it cannot be recommended`,
    );
  }

  if (component.kind === 'positional_fit') {
    if (item.metrics.length > 0) {
      issues.push(`${field}.metrics must be empty for positional fit`);
    }

    return;
  }

  if (item.metrics.length !== 1 || item.metrics[0] !== component.metric) {
    issues.push(`${field}.metrics must be ["${component.metric}"]`);
    return;
  }

  const statistic = statistics?.find(
    (entry) => entry.metric === component.metric,
  );

  if (!statistic?.coverage) {
    return;
  }

  const expected = assessMetricEvidence(
    component,
    statistic.value,
    statistic.coverage,
  );

  if (expected.status !== item.status) {
    issues.push(
      expected.status === 'scored'
        ? `${field} (${item.criterion}) must be scored: its statistic meets the evidence requirement`
        : `${field} (${item.criterion}) must be unavailable: its statistic is ${expected.reason === 'not_reported' ? 'not reported' : 'below the evidence requirement'}`,
    );
    return;
  }

  if (
    expected.status === 'scored' &&
    item.score !== null &&
    Math.abs(item.score - expected.score) >
      TRANSFER_ANALYSIS_LIMITS.scoreTolerance
  ) {
    issues.push(
      `${field}.score must be ${expected.score}, the profile normalisation of ${expected.value}`,
    );
  }
}

function suitabilityComponent(
  value: unknown,
  field: string,
  statisticMetrics: readonly string[] | null,
  issues: string[],
): SuitabilityComponent | null {
  const record = exactObject(
    value,
    field,
    SUITABILITY_COMPONENT_FIELDS,
    issues,
  );

  if (!record) {
    return null;
  }

  const criterion = requiredId(record.criterion, `${field}.criterion`, issues);
  const status = oneOf(
    record.status,
    `${field}.status`,
    SUITABILITY_COMPONENT_STATUSES,
    issues,
  );
  const score =
    record.score === null
      ? null
      : boundedNumber(record.score, `${field}.score`, 0, 100, issues);
  const weight = boundedNumber(record.weight, `${field}.weight`, 0, 1, issues);
  const metrics = list(
    record.metrics,
    `${field}.metrics`,
    0,
    TRANSFER_ANALYSIS_LIMITS.maxStatistics,
    issues,
    (item, itemField) => {
      if (typeof item === 'string' && statisticMetrics?.includes(item)) {
        return item;
      }

      issues.push(
        `${itemField} must be the metric id of one of the recommendation's statistics`,
      );
      return null;
    },
  );

  if (status === 'scored' && record.score === null) {
    issues.push(`${field}.score must be a number when scored`);
    return null;
  }

  if (status === 'unavailable' && record.score !== null) {
    issues.push(
      `${field}.score must be null when unavailable: missing evidence is not a score`,
    );
    return null;
  }

  return criterion !== null &&
    status &&
    (record.score === null || score !== null) &&
    weight !== null &&
    metrics
    ? { criterion, status, score, weight, metrics }
    : null;
}

function evidenceConfidence(
  value: unknown,
  field: string,
  issues: string[],
): EvidenceConfidence | null {
  const record = exactObject(
    value,
    field,
    ['level', 'rationale'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const level = oneOf(
    record.level,
    `${field}.level`,
    CONFIDENCE_LEVELS,
    issues,
  );
  const rationale = textList(record.rationale, `${field}.rationale`, 1, issues);

  return level && rationale ? { level, rationale } : null;
}

// --- Shortfall, coverage and limitations ------------------------------------

function recommendationShortfall(
  value: unknown,
  field: string,
  issues: string[],
): RecommendationShortfall | null {
  const record = exactObject(
    value,
    field,
    withPresent(
      value,
      ['requested', 'provided', 'reason'] as const,
      ['causes'] as const,
    ),
    issues,
  );

  if (!record) {
    return null;
  }

  const requested = count(record.requested, `${field}.requested`, issues, 1);
  const provided = count(record.provided, `${field}.provided`, issues);
  const reason = text(record.reason, `${field}.reason`, issues);

  const causes = Object.hasOwn(record, 'causes')
    ? shortfallCauses(record.causes, `${field}.causes`, issues)
    : undefined;

  return requested !== null &&
    provided !== null &&
    reason !== null &&
    causes !== null
    ? { requested, provided, reason, ...(causes && { causes }) }
    : null;
}

const COVERAGE_COUNT_FIELDS = [
  'targetClubMatches',
  'targetClubMatchesWithAdvancedStatistics',
  'targetClubMatchesWithLineups',
  'recruitmentMatches',
  'candidatesConsidered',
] as const;

const COVERAGE_FIELDS = [
  ...COVERAGE_COUNT_FIELDS,
  'earliestKickoffDate',
  'latestKickoffDate',
] as const;

function coverage(
  value: unknown,
  field: string,
  issues: string[],
): TransferAnalysisCoverage | null {
  const record = exactObject(value, field, COVERAGE_FIELDS, issues);

  if (!record) {
    return null;
  }

  const counts = countsOf(record, field, COVERAGE_COUNT_FIELDS, issues);
  const earliest =
    record.earliestKickoffDate === null
      ? null
      : isoDate(
          record.earliestKickoffDate,
          `${field}.earliestKickoffDate`,
          issues,
        );
  const latest =
    record.latestKickoffDate === null
      ? null
      : isoDate(record.latestKickoffDate, `${field}.latestKickoffDate`, issues);

  if (
    !counts ||
    (record.earliestKickoffDate !== null && earliest === null) ||
    (record.latestKickoffDate !== null && latest === null)
  ) {
    return null;
  }

  if (
    counts.targetClubMatchesWithAdvancedStatistics > counts.targetClubMatches ||
    counts.targetClubMatchesWithLineups > counts.targetClubMatches
  ) {
    issues.push(
      `${field}: target club matches with advanced statistics or line-ups cannot exceed targetClubMatches`,
    );
    return null;
  }

  if ((earliest === null) !== (latest === null)) {
    issues.push(`${field}: kick-off dates must both be set or both be null`);
    return null;
  }

  if (earliest !== null && latest !== null && earliest > latest) {
    issues.push(`${field}.earliestKickoffDate is after latestKickoffDate`);
    return null;
  }

  return {
    ...counts,
    earliestKickoffDate: earliest,
    latestKickoffDate: latest,
  };
}

function limitation(
  value: unknown,
  field: string,
  issues: string[],
): TransferAnalysisLimitation | null {
  const record = exactObject(
    value,
    field,
    ['code', 'message'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const code = oneOf(
    record.code,
    `${field}.code`,
    TRANSFER_ANALYSIS_LIMITATION_CODES,
    issues,
  );
  const message = text(record.message, `${field}.message`, issues);

  return code && message !== null ? { code, message } : null;
}
