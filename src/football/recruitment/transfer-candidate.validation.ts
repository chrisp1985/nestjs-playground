import {
  OBSERVED_POSITIONS,
  type ObservedPosition,
} from '../squad/position-mapping.js';
import {
  findCandidateMetric,
  type CandidateMetricDefinition,
} from './candidate-metrics.js';
import {
  METRIC_FILTER_OPERATORS,
  SORT_DIRECTIONS,
  type MetricFilterOperator,
  type SortDirection,
  type TransferCandidateCriteria,
} from './transfer-candidate.dto.js';

/*
 * Runtime validation of a transfer candidate search. Input is treated as
 * untrusted (it will come from an LLM tool call): every field is type-checked,
 * bounded, and unknown fields are rejected. Metric ids and operators are
 * resolved against fixed catalogues; nothing from the request is ever used as
 * SQL text.
 */

export const SEARCH_LIMITS = {
  defaultLimit: 20,
  maxLimit: 50,
  maxLeagueIds: 20,
  maxMetricFilters: 10,
  maxCoverageRequirements: 10,
  maxIdLength: 100,
  maxMinutes: 100_000,
  maxCoverageMatches: 1_000,
  /** Bound on filter values, well beyond any real aggregate. */
  maxAbsoluteFilterValue: 1_000_000_000,
} as const;

export const DEFAULT_SORT = {
  metric: 'minutesPlayed',
  direction: 'desc',
} as const;

export const SORT_TIE_BREAKERS = [
  'minutesPlayed desc (nulls last)',
  'playerId asc',
] as const;

/** Raised before any database work for a malformed search. */
export class InvalidTransferCandidateSearchError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid transfer candidate search: ${issues.join('; ')}`);
    this.name = 'InvalidTransferCandidateSearchError';
  }
}

export interface ResolvedMetricFilter {
  definition: CandidateMetricDefinition;
  operator: MetricFilterOperator;
  value: number;
}

export interface ResolvedCoverageRequirement {
  definition: CandidateMetricDefinition;
  minMatches: number | null;
  minMinutes: number | null;
}

/** A validated search: the public criteria plus the resolved definitions. */
export interface ValidatedTransferCandidateSearch {
  criteria: TransferCandidateCriteria;
  metricFilters: ResolvedMetricFilter[];
  coverageRequirements: ResolvedCoverageRequirement[];
  sort: { definition: CandidateMetricDefinition; direction: SortDirection };
}

const REQUEST_FIELDS = [
  'season',
  'leagueIds',
  'positions',
  'excludeClubId',
  'minMinutes',
  'metricFilters',
  'coverageRequirements',
  'sort',
  'limit',
] as const;

export function validateTransferCandidateSearch(
  input: unknown,
): ValidatedTransferCandidateSearch {
  const issues: string[] = [];
  const request = plainObject(input, 'request', REQUEST_FIELDS, issues);

  if (!request) {
    throw new InvalidTransferCandidateSearchError(issues);
  }

  const season = requiredId(request.season, 'season', issues);
  const leagueIds = optionalIdList(request.leagueIds, issues);
  const positions = optionalPositions(request.positions, issues);
  const excludeClubId =
    request.excludeClubId === undefined || request.excludeClubId === null
      ? null
      : requiredId(request.excludeClubId, 'excludeClubId', issues);
  const minMinutes = boundedInteger(
    request.minMinutes,
    'minMinutes',
    0,
    SEARCH_LIMITS.maxMinutes,
    issues,
  );
  const metricFilters = metricFilterList(request.metricFilters, issues);
  const coverageRequirements = coverageList(
    request.coverageRequirements,
    issues,
  );
  const sort = sortOption(request.sort, issues);
  const limit =
    request.limit === undefined
      ? SEARCH_LIMITS.defaultLimit
      : boundedInteger(
          request.limit,
          'limit',
          1,
          SEARCH_LIMITS.maxLimit,
          issues,
        );

  if (
    issues.length > 0 ||
    season === null ||
    minMinutes === null ||
    limit === null ||
    sort === null
  ) {
    throw new InvalidTransferCandidateSearchError(
      issues.length ? issues : ['request is invalid'],
    );
  }

  return {
    criteria: {
      season,
      leagueIds,
      positions,
      excludeClubId,
      minMinutes,
      metricFilters: metricFilters.map(({ definition, operator, value }) => ({
        metric: definition.id,
        kind: definition.kind,
        operator,
        value,
      })),
      coverageRequirements: coverageRequirements.map(
        ({ definition, minMatches, minMinutes: minutes }) => ({
          metric: definition.id,
          kind: definition.kind,
          minMatches,
          minMinutes: minutes,
          appliesTo:
            definition.kind === 'per90'
              ? 'per90_eligible_appearances'
              : 'reporting_appearances',
        }),
      ),
      sort: {
        metric: sort.definition.id,
        kind: sort.definition.kind,
        direction: sort.direction,
        nulls: 'last',
        tieBreakers: SORT_TIE_BREAKERS,
      },
      limit,
    },
    metricFilters,
    coverageRequirements,
    sort,
  };
}

// --- Fields ------------------------------------------------------------------

function optionalIdList(value: unknown, issues: string[]): string[] | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (!Array.isArray(value)) {
    issues.push('leagueIds must be an array of strings');
    return null;
  }

  if (value.length === 0) {
    issues.push('leagueIds must not be empty; omit it to search every league');
    return null;
  }

  if (value.length > SEARCH_LIMITS.maxLeagueIds) {
    issues.push(
      `leagueIds may contain at most ${SEARCH_LIMITS.maxLeagueIds} ids`,
    );
    return null;
  }

  const ids = value.map((item, index) =>
    requiredId(item, `leagueIds[${index}]`, issues),
  );

  return ids.includes(null) ? null : [...new Set(ids as string[])];
}

export function optionalPositions(
  value: unknown,
  issues: string[],
): ObservedPosition[] | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (!Array.isArray(value) || value.length === 0) {
    issues.push(
      'positions must be a non-empty array; omit it to search every position',
    );
    return null;
  }

  if (value.length > OBSERVED_POSITIONS.length) {
    issues.push(
      `positions may contain at most ${OBSERVED_POSITIONS.length} entries`,
    );
    return null;
  }

  const positions: ObservedPosition[] = [];

  value.forEach((item, index) => {
    if (
      typeof item !== 'string' ||
      !(OBSERVED_POSITIONS as readonly string[]).includes(item)
    ) {
      issues.push(
        `positions[${index}] must be one of ${OBSERVED_POSITIONS.join(', ')}`,
      );
    } else if (!positions.includes(item as ObservedPosition)) {
      positions.push(item as ObservedPosition);
    }
  });

  // Pitch order, so equal requests normalise to equal criteria.
  return positions.sort(
    (a, b) => OBSERVED_POSITIONS.indexOf(a) - OBSERVED_POSITIONS.indexOf(b),
  );
}

const FILTER_FIELDS = ['metric', 'operator', 'value'] as const;

function metricFilterList(
  value: unknown,
  issues: string[],
): ResolvedMetricFilter[] {
  const items = optionalArray(
    value,
    'metricFilters',
    SEARCH_LIMITS.maxMetricFilters,
    issues,
  );

  return items.flatMap((item, index) => {
    const field = `metricFilters[${index}]`;
    const filter = plainObject(item, field, FILTER_FIELDS, issues);

    if (!filter) {
      return [];
    }

    const definition = metric(filter.metric, `${field}.metric`, issues);
    const operator = oneOf(
      filter.operator,
      `${field}.operator`,
      METRIC_FILTER_OPERATORS,
      issues,
    );
    const numeric = finiteNumber(filter.value, `${field}.value`, issues);

    return definition && operator && numeric !== null
      ? [{ definition, operator, value: numeric }]
      : [];
  });
}

const COVERAGE_FIELDS = ['metric', 'minMatches', 'minMinutes'] as const;

function coverageList(
  value: unknown,
  issues: string[],
): ResolvedCoverageRequirement[] {
  const items = optionalArray(
    value,
    'coverageRequirements',
    SEARCH_LIMITS.maxCoverageRequirements,
    issues,
  );

  return items.flatMap((item, index) => {
    const field = `coverageRequirements[${index}]`;
    const requirement = plainObject(item, field, COVERAGE_FIELDS, issues);

    if (!requirement) {
      return [];
    }

    const definition = metric(requirement.metric, `${field}.metric`, issues);
    const minMatches =
      requirement.minMatches === undefined
        ? null
        : boundedInteger(
            requirement.minMatches,
            `${field}.minMatches`,
            0,
            SEARCH_LIMITS.maxCoverageMatches,
            issues,
          );
    const minMinutes =
      requirement.minMinutes === undefined
        ? null
        : boundedInteger(
            requirement.minMinutes,
            `${field}.minMinutes`,
            0,
            SEARCH_LIMITS.maxMinutes,
            issues,
          );

    if (!definition) {
      return [];
    }

    if (definition.coverage === null) {
      issues.push(
        `${field}.metric "${definition.id}" is an appearance metric and has no coverage; filter on it with metricFilters instead`,
      );
      return [];
    }

    if (requirement.minMinutes !== undefined && definition.kind !== 'per90') {
      issues.push(
        `${field}.minMinutes applies only to per-90 metrics; "${definition.id}" is not one`,
      );
      return [];
    }

    if (
      requirement.minMatches === undefined &&
      requirement.minMinutes === undefined
    ) {
      issues.push(`${field} must set minMatches or minMinutes`);
      return [];
    }

    return minMatches === null && minMinutes === null
      ? []
      : [{ definition, minMatches, minMinutes }];
  });
}

const SORT_FIELDS = ['metric', 'direction'] as const;

function sortOption(
  value: unknown,
  issues: string[],
): ValidatedTransferCandidateSearch['sort'] | null {
  if (value === undefined || value === null) {
    return {
      definition: findCandidateMetric(DEFAULT_SORT.metric)!,
      direction: DEFAULT_SORT.direction,
    };
  }

  const sort = plainObject(value, 'sort', SORT_FIELDS, issues);

  if (!sort) {
    return null;
  }

  const definition = metric(sort.metric, 'sort.metric', issues);
  const direction =
    sort.direction === undefined
      ? 'desc'
      : oneOf(sort.direction, 'sort.direction', SORT_DIRECTIONS, issues);

  return definition && direction ? { definition, direction } : null;
}

// --- Primitives --------------------------------------------------------------

export function plainObject<K extends string>(
  value: unknown,
  field: string,
  allowed: readonly K[],
  issues: string[],
): Partial<Record<K, unknown>> | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    issues.push(`${field} must be an object`);
    return null;
  }

  const unknown = Object.keys(value).filter(
    (key) => !(allowed as readonly string[]).includes(key),
  );

  if (unknown.length > 0) {
    issues.push(`${field} has unsupported fields: ${unknown.join(', ')}`);
    return null;
  }

  return value as Partial<Record<K, unknown>>;
}

export function optionalArray(
  value: unknown,
  field: string,
  max: number,
  issues: string[],
): unknown[] {
  if (value === undefined || value === null) {
    return [];
  }

  if (!Array.isArray(value)) {
    issues.push(`${field} must be an array`);
    return [];
  }

  if (value.length > max) {
    issues.push(`${field} may contain at most ${max} entries`);
    return [];
  }

  return value;
}

export function requiredId(
  value: unknown,
  field: string,
  issues: string[],
): string | null {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > SEARCH_LIMITS.maxIdLength ||
    // Control characters are never part of an identifier.
    // oxlint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    issues.push(
      `${field} must be a non-empty string of at most ${SEARCH_LIMITS.maxIdLength} printable characters`,
    );
    return null;
  }

  return value;
}

function metric(
  value: unknown,
  field: string,
  issues: string[],
): CandidateMetricDefinition | null {
  // A Map lookup, so names such as "__proto__" or "constructor" resolve to
  // nothing rather than to an inherited property.
  const definition =
    typeof value === 'string' ? findCandidateMetric(value) : undefined;

  if (!definition) {
    issues.push(
      `${field} must be a supported metric id (e.g. "goals.per90", "passAccuracy", "minutesPlayed")`,
    );
    return null;
  }

  return definition;
}

export function oneOf<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
  issues: string[],
): T | null {
  if (
    typeof value !== 'string' ||
    !(allowed as readonly string[]).includes(value)
  ) {
    issues.push(`${field} must be one of ${allowed.join(', ')}`);
    return null;
  }

  return value as T;
}

function finiteNumber(
  value: unknown,
  field: string,
  issues: string[],
): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Math.abs(value) > SEARCH_LIMITS.maxAbsoluteFilterValue
  ) {
    issues.push(
      `${field} must be a finite number with magnitude at most ${SEARCH_LIMITS.maxAbsoluteFilterValue}`,
    );
    return null;
  }

  return value;
}

export function boundedInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
  issues: string[],
): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    issues.push(`${field} must be an integer from ${min} to ${max}`);
    return null;
  }

  return value;
}
