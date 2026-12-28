import { Inject, Injectable } from '@nestjs/common';
import { untilAborted } from '../../../agent/agent-orchestration.service.js';
import { findCandidateMetric } from '../../recruitment/candidate-metrics.js';
import type {
  SearchDataCoverage,
  TransferCandidate,
  TransferCandidateSearchRequest,
  TransferCandidateSearchResult,
} from '../../recruitment/transfer-candidate.dto.js';
import { TransferCandidateService } from '../../recruitment/transfer-candidate.service.js';
import {
  DEFAULT_SORT,
  SEARCH_LIMITS,
} from '../../recruitment/transfer-candidate.validation.js';
import type { ObservedPosition } from '../../squad/position-mapping.js';
import {
  scoringProfileFor,
  type MetricScoringComponent,
  type ScoringProfile,
} from '../scoring/suitability-profiles.js';
import type { TransferAnalysisCriteria } from '../transfer-analysis.dto.js';
import { agreed } from '../transfer-analysis.evidence.js';

/** Injection token: most players pooled for one role, 1 to 50. */
export const RECRUITMENT_POOL_LIMIT = Symbol('RECRUITMENT_POOL_LIMIT');

export const DEFAULT_RECRUITMENT_POOL_LIMIT = SEARCH_LIMITS.maxLimit;

/** Further searches for a role whose pool the first one could not hold. */
export const MAX_METRIC_SEARCHES = 2;

/**
 * Searches in flight at once. Each aggregates the whole recruitment scope in
 * a transaction of its own, taking a database connection; see the README for
 * measurements.
 */
export const MAX_CONCURRENT_SEARCHES = 3;

export type PooledRole =
  | {
      status: 'searched';
      position: ObservedPosition;
      searchedBy: string[];
      eligiblePlayers: number;
      playerIds: string[];
      truncated: boolean;
    }
  | { status: 'unsupported'; position: ObservedPosition; reason: string };

export interface RecruitmentPool {
  limitPerRole: number;
  /** Observed minutes below which nobody is pooled; 0 without a search. */
  minMinutes: number;
  /** In the order the positions were given. */
  roles: PooledRole[];
  /** Every pooled player once, by player id. */
  candidates: TransferCandidate[];
  /** Null when no role was searched. */
  dataCoverage: SearchDataCoverage | null;
  /** Left out by the search itself, over an ambiguous club. */
  excludedWithAmbiguousClubEvidence: number;
}

/**
 * Retrieves the players considered for each recruitment role, directly from
 * the candidate search. Deterministic: the LLM neither chooses the criteria
 * nor sees the pool.
 *
 * A role is first searched by observed minutes. Only if more players are
 * eligible than the pool holds is it searched again, by the metrics that
 * weigh most in the role's scoring profile, so that a strong player with few
 * minutes is not lost to the ordering alone. The lists are then merged in
 * turn, best first, up to the limit.
 *
 * That widens the pool; it does not make it complete. A truncated pool holds
 * neither every eligible player nor certainly the highest scoring ones, and
 * is reported as truncated.
 */
@Injectable()
export class RecruitmentPoolService {
  constructor(
    @Inject(TransferCandidateService)
    private readonly search: Pick<TransferCandidateService, 'searchCandidates'>,
    @Inject(RECRUITMENT_POOL_LIMIT)
    private readonly limitPerRole: number,
  ) {
    if (
      !Number.isSafeInteger(limitPerRole) ||
      limitPerRole < 1 ||
      limitPerRole > SEARCH_LIMITS.maxLimit
    ) {
      throw new Error(
        `The recruitment pool limit must be an integer from 1 to ${SEARCH_LIMITS.maxLimit}`,
      );
    }
  }

  /** Starts no further search once the signal aborts, and then rejects. */
  async gather(
    criteria: TransferAnalysisCriteria,
    positions: readonly ObservedPosition[],
    signal: AbortSignal,
  ): Promise<RecruitmentPool> {
    const run = (
      position: ObservedPosition,
      profile: ScoringProfile,
      metric?: MetricScoringComponent,
    ) =>
      untilAborted(
        this.search.searchCandidates(
          searchRequest(criteria, position, profile, this.limitPerRole, metric),
        ),
        signal,
      );
    const supported = positions.flatMap((position) => {
      const lookup = scoringProfileFor(position);

      return lookup.status === 'supported'
        ? [{ position, profile: lookup.profile }]
        : [];
    });
    const first = await mapConcurrently(supported, ({ position, profile }) =>
      run(position, profile),
    );
    const further = await mapConcurrently(
      supported.flatMap((role, index) =>
        first[index].totalEligibleCandidates > first[index].returnedCandidates
          ? searchMetrics(role.profile).map((metric) => ({ ...role, metric }))
          : [],
      ),
      async ({ position, profile, metric }) => ({
        position,
        metric: metric.metric,
        result: await run(position, profile, metric),
      }),
    );
    const searches = [...first, ...further.map((item) => item.result)];

    checkSnapshot(searches);

    const observations = new Map<string, TransferCandidate[]>();

    for (const candidate of searches.flatMap((item) => item.candidates)) {
      observations.set(candidate.playerId, [
        ...(observations.get(candidate.playerId) ?? []),
        candidate,
      ]);
    }

    const roles = positions.map((position): PooledRole => {
      const index = supported.findIndex((role) => role.position === position);

      if (index === -1) {
        const lookup = scoringProfileFor(position);

        return {
          status: 'unsupported',
          position,
          reason: lookup.status === 'unsupported' ? lookup.reason : '',
        };
      }

      const byMetric = further.filter((item) => item.position === position);
      const playerIds = mergeInTurn(
        [first[index], ...byMetric.map((item) => item.result)].map((result) =>
          result.candidates.map((item) => item.playerId),
        ),
        this.limitPerRole,
      );
      const eligiblePlayers = first[index].totalEligibleCandidates;

      return {
        status: 'searched',
        position,
        searchedBy: [
          DEFAULT_SORT.metric,
          ...byMetric.map((item) => item.metric),
        ],
        eligiblePlayers,
        playerIds,
        truncated: eligiblePlayers > playerIds.length,
      };
    });
    const pooled = new Set(
      roles.flatMap((role) =>
        role.status === 'searched' ? role.playerIds : [],
      ),
    );

    return {
      limitPerRole: this.limitPerRole,
      minMinutes: Math.min(
        ...(supported.length > 0
          ? supported.map(({ profile }) => profile.minimumEvidence.minutes)
          : [0]),
      ),
      roles,
      candidates: [...pooled]
        .toSorted((a, b) => (a < b ? -1 : 1))
        .map((playerId) => observation(observations.get(playerId)!)),
      dataCoverage: searches.at(0)?.dataCoverage ?? null,
      excludedWithAmbiguousClubEvidence: Math.max(
        0,
        ...first.map(
          (item) => item.exclusion?.excludedWithAmbiguousClubEvidence ?? 0,
        ),
      ),
    };
  }
}

/**
 * Nobody below the profile's minimum minutes can be scored, so they are not
 * searched for. A metric search also asks for the evidence the profile needs
 * to score that metric, or tiny samples would lead the list.
 */
function searchRequest(
  criteria: TransferAnalysisCriteria,
  position: ObservedPosition,
  profile: ScoringProfile,
  limit: number,
  component?: MetricScoringComponent,
): TransferCandidateSearchRequest {
  return {
    season: criteria.season,
    leagueIds: criteria.recruitmentLeagueIds,
    positions: [position],
    excludeClubId: criteria.clubId,
    minMinutes: profile.minimumEvidence.minutes,
    limit,
    ...(component && {
      sort: {
        metric: component.metric,
        direction:
          component.direction === 'higher_is_better'
            ? ('desc' as const)
            : ('asc' as const),
      },
      coverageRequirements: [
        {
          metric: component.metric,
          minMatches: component.evidence.minMatches,
          ...(findCandidateMetric(component.metric)?.kind === 'per90' && {
            minMinutes: component.evidence.minMinutes,
          }),
        },
      ],
    }),
  };
}

/** Required metrics first, then by weight; ties keep the profile's order. */
export function searchMetrics(
  profile: ScoringProfile,
): MetricScoringComponent[] {
  return profile.components
    .filter((item) => item.kind === 'metric')
    .toSorted(
      (a, b) => Number(b.required) - Number(a.required) || b.weight - a.weight,
    )
    .slice(0, MAX_METRIC_SEARCHES);
}

/** The first of each list, then the second of each, without repeats. */
export function mergeInTurn(
  lists: readonly (readonly string[])[],
  limit: number,
): string[] {
  const merged = new Set<string>();
  const longest = Math.max(0, ...lists.map((list) => list.length));

  for (let index = 0; index < longest; index++) {
    for (const list of lists) {
      if (merged.size < limit && index < list.length) {
        merged.add(list[index]);
      }
    }
  }

  return [...merged];
}

/** Searches read separate snapshots, which must be of the same data. */
function checkSnapshot(
  searches: readonly TransferCandidateSearchResult[],
): void {
  agreed(
    searches.map((item) => item.dataCoverage),
    'the recruitment data',
  );
}

/**
 * One player's observations, which must agree in everything but the search's
 * own ordering and filters.
 */
function observation(items: readonly TransferCandidate[]): TransferCandidate {
  agreed(
    items.map(({ rank: _rank, sortValue: _sortValue, ...evidence }) => {
      const { matchedRequestedPositions: _matched, ...positions } =
        evidence.positions;

      return { ...evidence, positions };
    }),
    `the statistics of player ${items[0].playerId}`,
  );

  return items[0];
}

async function mapConcurrently<T, R>(
  items: readonly T[],
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let failed = false;
  const work = async () => {
    while (next < items.length && !failed) {
      const index = next++;

      try {
        results[index] = await map(items[index]);
      } catch (error: unknown) {
        failed = true;
        throw error;
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(MAX_CONCURRENT_SEARCHES, items.length) },
      () => work(),
    ),
  );

  return results;
}
