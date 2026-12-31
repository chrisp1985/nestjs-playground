import { isDeepStrictEqual } from 'node:util';
import {
  boundedInteger,
  oneOf,
  requiredId,
  SEARCH_LIMITS,
} from '../../recruitment/transfer-candidate.validation.js';
import { OBSERVED_POSITIONS } from '../../squad/position-mapping.js';
import { scoringProfileFor } from '../scoring/suitability-profiles.js';
import type {
  RecommendationShortfall,
  SquadNeed,
  TransferAnalysisCoverage,
  TransferAnalysisCriteria,
  TransferRecommendation,
} from '../transfer-analysis.dto.js';
import {
  count,
  countsOf,
  exactObject,
  list,
  text,
  unique,
  withPresent,
} from '../transfer-analysis.validation-primitives.js';
import {
  assessRanking,
  compareRankingKeys,
  ownPlayerRestriction,
  rankingPolicyFeatures,
  restrictionOf,
  type RankingKey,
} from './recruitment-ranking.policy.js';
import {
  BUDGET_ENFORCEMENTS,
  NARRATIVE_FALLBACK_REASONS,
  RANKING_REASON_CODES,
  RANKING_TIERS,
  SHORTFALL_CAUSE_CODES,
  type NarrativeProvenance,
  type RankingReason,
  type RecommendationRanking,
  type RecruitmentPoolCounts,
  type RecruitmentRoleCoverage,
  type RecruitmentSelectionSummary,
  type ShortfallCause,
} from './recruitment-selection.dto.js';
import { budgetEnforcement } from './recruitment-selection.js';

/*
 * Runtime validation of how a list was selected: first the shape, then
 * whether the tiers, the order and the counts follow from the rules and from
 * each other. Applies only to results that have these fields.
 *
 * The tiers and order are recomputed, so they are only checked for results
 * that name a version of the policy whose rules are still known here.
 */

// --- Shape -------------------------------------------------------------------

export function recommendationRanking(
  value: unknown,
  field: string,
  issues: string[],
): RecommendationRanking | null {
  const record = exactObject(
    value,
    field,
    ['policyId', 'policyVersion', 'tier', 'reasons'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const policyId = requiredId(record.policyId, `${field}.policyId`, issues);
  const policyVersion = requiredId(
    record.policyVersion,
    `${field}.policyVersion`,
    issues,
  );
  const tier = oneOf(record.tier, `${field}.tier`, RANKING_TIERS, issues);
  const reasons = list(
    record.reasons,
    `${field}.reasons`,
    1,
    RANKING_REASON_CODES.length,
    issues,
    coded<RankingReason['code'], RankingReason>(RANKING_REASON_CODES),
  );

  return policyId !== null && policyVersion !== null && tier && reasons
    ? { policyId, policyVersion, tier, reasons }
    : null;
}

export const shortfallCauses = (
  value: unknown,
  field: string,
  issues: string[],
): ShortfallCause[] | null =>
  list(
    value,
    field,
    1,
    SHORTFALL_CAUSE_CODES.length,
    issues,
    coded<ShortfallCause['code'], ShortfallCause>(SHORTFALL_CAUSE_CODES),
  );

function coded<
  Code extends string,
  Item extends { code: Code; statement: string },
>(codes: readonly Code[]) {
  return (value: unknown, field: string, issues: string[]): Item | null => {
    const record = exactObject(
      value,
      field,
      ['code', 'statement'] as const,
      issues,
    );

    if (!record) {
      return null;
    }

    const code = oneOf(record.code, `${field}.code`, codes, issues);
    const statement = text(record.statement, `${field}.statement`, issues);

    return code && statement !== null ? ({ code, statement } as Item) : null;
  };
}

export function recruitmentSummary(
  value: unknown,
  field: string,
  issues: string[],
): RecruitmentSelectionSummary | null {
  const record = exactObject(
    value,
    field,
    [
      'rankingPolicy',
      'budgetEnforcement',
      'poolLimitPerRole',
      'minMinutes',
      'roles',
      'pool',
      'scope',
      'narrative',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const rankingPolicy = policyDescription(
    record.rankingPolicy,
    `${field}.rankingPolicy`,
    issues,
  );
  const enforcement =
    record.budgetEnforcement === null
      ? null
      : oneOf(
          record.budgetEnforcement,
          `${field}.budgetEnforcement`,
          BUDGET_ENFORCEMENTS,
          issues,
        );
  const poolLimitPerRole = boundedInteger(
    record.poolLimitPerRole,
    `${field}.poolLimitPerRole`,
    1,
    SEARCH_LIMITS.maxLimit,
    issues,
  );
  const minMinutes = count(record.minMinutes, `${field}.minMinutes`, issues);
  const roles = list(
    record.roles,
    `${field}.roles`,
    0,
    OBSERVED_POSITIONS.length,
    issues,
    roleCoverage,
  );
  const pool = poolCounts(record.pool, `${field}.pool`, issues);
  const scope = text(record.scope, `${field}.scope`, issues);
  const narrative = narrativeProvenance(
    record.narrative,
    `${field}.narrative`,
    issues,
  );

  return rankingPolicy &&
    (record.budgetEnforcement === null || enforcement) &&
    poolLimitPerRole !== null &&
    minMinutes !== null &&
    roles &&
    pool &&
    scope !== null &&
    narrative
    ? {
        rankingPolicy,
        budgetEnforcement: enforcement,
        poolLimitPerRole,
        minMinutes,
        roles,
        pool,
        scope,
        narrative,
      }
    : null;
}

function policyDescription(
  value: unknown,
  field: string,
  issues: string[],
): RecruitmentSelectionSummary['rankingPolicy'] | null {
  const record = exactObject(
    value,
    field,
    ['id', 'version', 'description'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const id = requiredId(record.id, `${field}.id`, issues);
  const version = requiredId(record.version, `${field}.version`, issues);
  const description = text(record.description, `${field}.description`, issues);

  return id !== null && version !== null && description !== null
    ? { id, version, description }
    : null;
}

const ROLE_COUNT_FIELDS = [
  'eligiblePlayers',
  'pooledPlayers',
  'scoredPlayers',
] as const;

function roleCoverage(
  value: unknown,
  field: string,
  issues: string[],
): RecruitmentRoleCoverage | null {
  const record = exactObject(
    value,
    field,
    [
      'position',
      'status',
      'reason',
      'searchedBy',
      'truncated',
      ...ROLE_COUNT_FIELDS,
    ] as const,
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
  const status = oneOf(
    record.status,
    `${field}.status`,
    ['searched', 'unsupported'] as const,
    issues,
  );
  const reason =
    record.reason === null
      ? null
      : text(record.reason, `${field}.reason`, issues);
  const searchedBy = list(
    record.searchedBy,
    `${field}.searchedBy`,
    0,
    SEARCH_LIMITS.maxMetricFilters,
    issues,
    requiredId,
  );
  const counts = countsOf(record, field, ROLE_COUNT_FIELDS, issues);
  const { truncated } = record;

  if (typeof truncated !== 'boolean') {
    issues.push(`${field}.truncated must be a boolean`);
    return null;
  }

  if (!position || !status || !searchedBy || !counts) {
    return null;
  }

  if ((status === 'unsupported') !== (reason !== null)) {
    issues.push(`${field}.reason must be set exactly when unsupported`);
  }

  if ((status === 'searched') !== searchedBy.length > 0) {
    issues.push(`${field}.searchedBy must be set exactly when searched`);
  }

  if (counts.pooledPlayers > counts.eligiblePlayers) {
    issues.push(`${field}.pooledPlayers cannot exceed eligiblePlayers`);
  }

  if (truncated !== counts.eligiblePlayers > counts.pooledPlayers) {
    issues.push(
      `${field}.truncated must say whether eligible players were left out`,
    );
  }

  return { position, status, reason, searchedBy, truncated, ...counts };
}

const POOL_COUNT_FIELDS = [
  'distinctPlayers',
  'observedInOwnSquad',
  'unscorable',
  'scored',
  'excludedSellingClub',
  'excludedAboveFeeCap',
  'ranked',
] as const;

/** Absent before ranking policy 1.2.0; checkSelection knows the version. */
const OWN_PLAYER_COUNT_FIELDS = [
  'excludedAlreadyAtClub',
  'excludedOnLoanFromClub',
] as const;

function poolCounts(
  value: unknown,
  field: string,
  issues: string[],
): RecruitmentPoolCounts | null {
  const record = exactObject(
    value,
    field,
    withPresent(
      value,
      [...POOL_COUNT_FIELDS, 'tiers'] as const,
      OWN_PLAYER_COUNT_FIELDS,
    ),
    issues,
  );

  if (!record) {
    return null;
  }

  const counts = countsOf(record, field, POOL_COUNT_FIELDS, issues);
  const ownCounts = countsOf(
    record,
    field,
    OWN_PLAYER_COUNT_FIELDS.filter((key) => record[key] !== undefined),
    issues,
  );
  const tierRecord = exactObject(
    record.tiers,
    `${field}.tiers`,
    RANKING_TIERS,
    issues,
  );
  const tiers =
    tierRecord && countsOf(tierRecord, `${field}.tiers`, RANKING_TIERS, issues);

  if (!counts || !ownCounts || !tiers) {
    return null;
  }

  const adds = (total: number, parts: number[], name: string) => {
    if (total !== parts.reduce((sum, item) => sum + item, 0)) {
      issues.push(`${field}.${name} does not add up`);
    }
  };

  adds(
    counts.distinctPlayers,
    [counts.observedInOwnSquad, counts.unscorable, counts.scored],
    'distinctPlayers',
  );
  adds(
    counts.scored,
    [
      ...Object.values(ownCounts),
      counts.excludedSellingClub,
      counts.excludedAboveFeeCap,
      counts.ranked,
    ],
    'scored',
  );
  adds(counts.ranked, Object.values(tiers), 'ranked');

  return {
    ...counts,
    ...ownCounts,
    tiers,
  };
}

function narrativeProvenance(
  value: unknown,
  field: string,
  issues: string[],
): NarrativeProvenance | null {
  const record = exactObject(
    value,
    field,
    ['source', 'fallbackReason'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const source = oneOf(
    record.source,
    `${field}.source`,
    ['llm', 'application'] as const,
    issues,
  );
  const fallbackReason =
    record.fallbackReason === null
      ? null
      : oneOf(
          record.fallbackReason,
          `${field}.fallbackReason`,
          NARRATIVE_FALLBACK_REASONS,
          issues,
        );

  if (source && (source === 'application') !== (fallbackReason !== null)) {
    issues.push(
      `${field}.fallbackReason must be set exactly when the application wrote the texts`,
    );
  }

  return source && { source, fallbackReason };
}

// --- Consistency -------------------------------------------------------------

export interface SelectionSubject {
  criteria: TransferAnalysisCriteria | null;
  squadNeeds: readonly SquadNeed[] | null;
  recommendations: readonly TransferRecommendation[];
  shortfall: RecommendationShortfall | null;
  dataCoverage: TransferAnalysisCoverage | null;
}

export function checkSelection(
  recruitment: RecruitmentSelectionSummary,
  {
    criteria,
    squadNeeds,
    recommendations,
    shortfall,
    dataCoverage,
  }: SelectionSubject,
  issues: string[],
): void {
  const { pool, roles, rankingPolicy } = recruitment;
  const expect = (actual: unknown, expected: unknown, path: string) => {
    if (!isDeepStrictEqual(actual, expected)) {
      issues.push(`${path} must be ${JSON.stringify(expected)}`);
    }
  };

  const policy = rankingPolicyFeatures(rankingPolicy.id, rankingPolicy.version);

  for (const key of OWN_PLAYER_COUNT_FIELDS) {
    if (policy && policy.transferSequence !== (pool[key] !== undefined)) {
      issues.push(
        `recruitment.pool must ${policy.transferSequence ? '' : 'not '}have ${key} under ranking policy ${rankingPolicy.version}`,
      );
    }
  }

  if (squadNeeds) {
    expect(
      roles.map((role) => role.position),
      squadNeeds.map((need) => need.position),
      'recruitment.roles positions',
    );
  }

  roles.forEach((role, index) => {
    const { status } = scoringProfileFor(role.position);

    expect(
      role.status,
      // Without a club to analyse there are no needs, and so no roles.
      status === 'supported' ? 'searched' : 'unsupported',
      `recruitment.roles[${index}].status`,
    );

    if (
      role.pooledPlayers > recruitment.poolLimitPerRole ||
      role.pooledPlayers > pool.distinctPlayers ||
      role.scoredPlayers > pool.scored
    ) {
      issues.push(`recruitment.roles[${index}] exceeds the pool`);
    }
  });

  if (dataCoverage) {
    expect(
      dataCoverage.candidatesConsidered,
      pool.distinctPlayers,
      'dataCoverage.candidatesConsidered',
    );
  }

  if (criteria) {
    expect(
      recruitment.budgetEnforcement,
      budgetEnforcement(criteria),
      'recruitment.budgetEnforcement',
    );
    expect(
      recommendations.length,
      Math.min(pool.ranked, criteria.recommendationCount),
      'the number of recommendations',
    );

    if (
      recruitment.budgetEnforcement !== 'strict' &&
      pool.excludedAboveFeeCap > 0
    ) {
      issues.push(
        'recruitment.pool.excludedAboveFeeCap needs strict budget enforcement',
      );
    }
  }

  if (shortfall) {
    if (!shortfall.causes) {
      issues.push('shortfall.causes must say what the shortfall consists of');
    } else {
      unique(
        shortfall.causes.map((cause) => cause.code),
        'shortfall.causes',
        'code',
        issues,
      );
      expect(
        shortfall.causes.some((cause) => cause.code === 'policy_exclusion'),
        pool.excludedSellingClub + pool.excludedAboveFeeCap > 0,
        'shortfall.causes having policy_exclusion',
      );
      expect(
        shortfall.causes.some((cause) => cause.code === 'already_at_club'),
        (pool.excludedAlreadyAtClub ?? 0) > 0,
        'shortfall.causes having already_at_club',
      );
      expect(
        shortfall.causes.some((cause) => cause.code === 'on_loan_from_club'),
        (pool.excludedOnLoanFromClub ?? 0) > 0,
        'shortfall.causes having on_loan_from_club',
      );
    }
  }

  recommendations.forEach((item, index) => {
    const { ranking, feasibility, recruitmentPreference } = item;
    const field = `recommendations[${index}]`;

    if (!ranking || !feasibility) {
      issues.push(`${field} must have its ranking and feasibility`);
      return;
    }

    expect(ranking.policyId, rankingPolicy.id, `${field}.ranking.policyId`);
    expect(
      ranking.policyVersion,
      rankingPolicy.version,
      `${field}.ranking.policyVersion`,
    );

    const features = rankingPolicyFeatures(
      ranking.policyId,
      ranking.policyVersion,
    );

    if (!features) {
      return;
    }

    if (features.preference !== (recruitmentPreference !== undefined)) {
      issues.push(
        `${field} must ${features.preference ? '' : 'not '}have a recruitmentPreference under ranking policy ${ranking.policyVersion}`,
      );
    }

    // One club, and so one profile, for the whole list.
    expect(
      recruitmentPreference?.profile,
      recommendations[0].recruitmentPreference?.profile,
      `${field}.recruitmentPreference.profile`,
    );

    const expected = assessRanking(feasibility);

    expect(ranking.tier, expected.tier, `${field}.ranking.tier`);
    expect(
      ranking.reasons.map((reason) => reason.code),
      expected.reasons,
      `${field}.ranking.reasons codes`,
    );

    if (restrictionOf(feasibility, recruitment.budgetEnforcement)) {
      issues.push(`${field} is excluded by the requested policy`);
    }

    const own =
      features.transferSequence && criteria
        ? ownPlayerRestriction(
            criteria.clubId,
            item.mostRecentObservedClub,
            feasibility,
          )
        : null;

    if (own) {
      issues.push(
        `${field} is documented as ${own === 'already_at_recruiting_club' ? 'already at' : 'signed and lent out by'} the recruiting club`,
      );
    }
  });

  RANKING_TIERS.forEach((tier) => {
    const listed = recommendations.filter(
      (item) => item.ranking?.tier === tier,
    ).length;

    if (listed > pool.tiers[tier]) {
      issues.push(`recruitment.pool.tiers.${tier} is less than recommended`);
    }
  });
}

/** The order of recommendations that all have a ranking. */
export function checkRankingOrder(
  recommendations: readonly TransferRecommendation[],
  issues: string[],
): void {
  const keys = recommendations.map((item): RankingKey => ({
    tier: item.ranking!.tier,
    // Absent from results of policy versions without preferences.
    rankingScore:
      item.recruitmentPreference?.adjustment.rankingScore ??
      item.suitability.score,
    score: item.suitability.score,
    confidence: item.evidenceConfidence.level,
    minutes:
      item.statistics.find((entry) => entry.metric === 'minutesPlayed')
        ?.value ?? 0,
    playerId: item.player.playerId,
  }));

  const checkable = recommendations.every(
    ({ ranking }) =>
      rankingPolicyFeatures(ranking!.policyId, ranking!.policyVersion) !== null,
  );

  if (!checkable) {
    return;
  }

  keys.forEach((key, index) => {
    if (index > 0 && compareRankingKeys(keys[index - 1], key) > 0) {
      issues.push(
        `recommendations[${index}] belongs above the one ranked before it, by the ranking policy`,
      );
    }
  });
}
