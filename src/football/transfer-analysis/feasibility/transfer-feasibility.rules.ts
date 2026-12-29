import type { RecommendationCompetitiveContext } from '../competitive-context/competitive-context.dto.js';
import { methodologyKey } from '../recruitment-evidence/recruitment-evidence.file.js';
import type {
  AvailabilityReport,
  ClubReputationAssessment,
  ClubRivalry,
  CompletedTransfer,
  EvidenceProvenance,
  TransferFeeEstimate,
} from '../recruitment-evidence/recruitment-evidence.types.js';
import type {
  RecommendationObservedClub,
  RecruitmentPolicy,
} from '../transfer-analysis.dto.js';
import type {
  AvailabilityStatus,
  Cited,
  EvidenceUse,
  FeasibilityGap,
  FeeAssessment,
  FeeComparisonStatus,
  PolicyFlag,
  PolicyStatus,
  RecentTransferStatus,
  ReputationStatus,
  RivalryStatus,
  SportingSignalStatus,
} from './transfer-feasibility.dto.js';

/*
 * The rules behind a feasibility assessment. Pure, and shared by the service
 * that applies them and the runtime validation that checks them.
 *
 * First each record is cited: labelled with how it may be used. Then the
 * findings follow from the records labelled `used`.
 */

/** A finding that evidence cannot settle, whatever the records say. */
export type OverridingGap = Extract<
  FeasibilityGap,
  'lookup_failed' | 'ambiguous_club'
>;

export interface Finding<Status extends string> {
  status: Status;
  reason: FeasibilityGap | null;
}

const DAY_MS = 86_400_000;

/** Whole days from one UTC date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

export function used<T extends { use: EvidenceUse }>(items: readonly T[]): T[] {
  return items.filter((item) => item.use === 'used');
}

// --- Citing evidence ---------------------------------------------------------

/** Records of one kind quoted per player or club. */
export const MAX_CITED_RECORDS = 10;

/** A stable order, whatever order the source returned. */
export function mostRecentFirst<T extends EvidenceProvenance>(
  records: readonly T[],
): T[] {
  // By code unit, so the order does not depend on the locale.
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  return records.toSorted(
    (a, b) =>
      compare(b.asOfDate, a.asOfDate) || compare(a.recordId, b.recordId),
  );
}

/**
 * A source's latest record replaces its earlier ones, so a source that
 * changed its mind does not conflict with itself. Different sources stand
 * side by side.
 */
export function citeBySource<T extends EvidenceProvenance>(
  records: readonly T[],
  assessedOn: string,
  maxAgeDays: number,
): Cited<T>[] {
  return citeLatest(records, assessedOn, maxAgeDays, (item) => item.source);
}

export function citeRivalries(
  records: readonly ClubRivalry[],
  assessedOn: string,
): Cited<ClubRivalry>[] {
  return records.map((record) => ({
    ...record,
    use: record.asOfDate > assessedOn ? 'future_dated' : 'used',
  }));
}

/** Only the latest completed transfer is used, however old it is. */
export function citeTransfers(
  records: readonly CompletedTransfer[],
  assessedOn: string,
): Cited<CompletedTransfer>[] {
  const latest = latestDate(
    records
      .filter((record) => record.asOfDate <= assessedOn)
      .map((record) => record.completedDate),
  );

  return records.map((record) => ({
    ...record,
    use:
      record.asOfDate > assessedOn
        ? 'future_dated'
        : record.completedDate === latest
          ? 'used'
          : 'superseded',
  }));
}

/** Used only where both clubs have a current score by one methodology. */
export function citeReputations(
  records: readonly ClubReputationAssessment[],
  assessedOn: string,
  maxAgeDays: number,
): Cited<ClubReputationAssessment>[] {
  const cited = citeLatest(records, assessedOn, maxAgeDays, (item) =>
    JSON.stringify([item.clubId, methodologyKey(item.methodology)]),
  );
  const current = used(cited);
  const hasCounterpart = (item: ClubReputationAssessment) =>
    current.some(
      (other) =>
        other.clubId !== item.clubId &&
        methodologyKey(other.methodology) === methodologyKey(item.methodology),
    );

  return cited.map((item) =>
    item.use === 'used' && !hasCounterpart(item)
      ? { ...item, use: 'not_comparable' }
      : item,
  );
}

function citeLatest<T extends EvidenceProvenance>(
  records: readonly T[],
  assessedOn: string,
  maxAgeDays: number,
  keyOf: (record: T) => string,
): Cited<T>[] {
  const latest = new Map<string, string>();

  for (const record of records) {
    const key = keyOf(record);

    if (
      record.asOfDate <= assessedOn &&
      record.asOfDate > (latest.get(key) ?? '')
    ) {
      latest.set(key, record.asOfDate);
    }
  }

  return records.map((record) => ({
    ...record,
    use:
      record.asOfDate > assessedOn
        ? 'future_dated'
        : record.asOfDate !== latest.get(keyOf(record))
          ? 'superseded'
          : daysBetween(record.asOfDate, assessedOn) > maxAgeDays
            ? 'stale'
            : 'used',
  }));
}

function latestDate(dates: readonly string[]): string | undefined {
  return dates.toSorted().at(-1);
}

// --- Fee ---------------------------------------------------------------------

export function feeFinding(
  maxFeePerPlayerGbp: number | null,
  evidence: readonly Cited<TransferFeeEstimate>[],
  gap: OverridingGap | null,
): Finding<FeeComparisonStatus> &
  Pick<FeeAssessment, 'estimatedRangeGbp' | 'conflictingEstimates'> {
  const estimates = used(evidence);
  const lows = estimates.map((item) => item.minGbp);
  const highs = estimates.map((item) => item.maxGbp);
  const range =
    estimates.length > 0
      ? { minGbp: Math.min(...lows), maxGbp: Math.max(...highs) }
      : null;
  const context = {
    estimatedRangeGbp: range,
    // Ranges on a line all overlap exactly when no low exceeds any high.
    conflictingEstimates:
      range !== null && Math.max(...lows) > Math.min(...highs),
  };

  if (maxFeePerPlayerGbp === null) {
    return { status: 'unknown', reason: 'no_fee_cap_requested', ...context };
  }

  if (gap !== null || range === null) {
    return { ...unknown(evidence, gap), ...context };
  }

  return {
    status:
      range.maxGbp <= maxFeePerPlayerGbp
        ? 'within_estimate'
        : range.minGbp > maxFeePerPlayerGbp
          ? 'above_estimate'
          : 'overlaps_budget',
    reason: null,
    ...context,
  };
}

// --- Signals -----------------------------------------------------------------

export function rivalryFinding(
  evidence: readonly Cited<ClubRivalry>[],
  gap: OverridingGap | null,
): Finding<RivalryStatus> {
  return gap === null && used(evidence).length > 0
    ? { status: 'documented', reason: null }
    : unknown(evidence, gap);
}

export function recentTransferFinding(
  evidence: readonly Cited<CompletedTransfer>[],
  assessedOn: string,
  windowDays: number,
  gap: OverridingGap | null,
): Finding<RecentTransferStatus> {
  const latest = used(evidence);

  if (gap !== null || latest.length === 0) {
    return unknown(evidence, gap);
  }

  if (new Set(latest.map((item) => item.toClubId)).size > 1) {
    return { status: 'conflicting', reason: null };
  }

  return {
    status:
      daysBetween(latest[0].completedDate, assessedOn) <= windowDays
        ? 'recent_transfer'
        : 'older_transfer',
    reason: null,
  };
}

export function availabilityFinding(
  evidence: readonly Cited<AvailabilityReport>[],
  gap: OverridingGap | null,
): Finding<AvailabilityStatus> {
  const reports = new Set(used(evidence).map((item) => item.availability));

  if (gap !== null || reports.size === 0) {
    return unknown(evidence, gap);
  }

  return {
    status: reports.size > 1 ? 'conflicting' : [...reports][0],
    reason: null,
  };
}

/** Every comparable pair of scores must point the same way. */
export function reputationFinding(
  targetClubId: string,
  evidence: readonly Cited<ClubReputationAssessment>[],
  gap: OverridingGap | null,
): Finding<ReputationStatus> {
  const ofTarget = ({ clubId }: { clubId: string }) => clubId === targetClubId;
  const scores = used(evidence);

  if (gap === null && scores.length > 0) {
    const directions = new Set(
      scores
        .filter(ofTarget)
        .flatMap((target) =>
          scores
            .filter(
              (other) =>
                !ofTarget(other) &&
                methodologyKey(other.methodology) ===
                  methodologyKey(target.methodology),
            )
            .map((other) => reputationDirection(target, other)),
        ),
    );

    return {
      status: directions.size > 1 ? 'conflicting' : [...directions][0],
      reason: null,
    };
  }

  const current = evidence.filter((item) => item.use === 'not_comparable');
  const bothClubs = (items: readonly { clubId: string }[]) =>
    items.some(ofTarget) && items.some((item) => !ofTarget(item));

  if (gap === null && bothClubs(current)) {
    return { status: 'unknown', reason: 'different_methodologies' };
  }

  // One club without any record is missing evidence, not stale evidence.
  return unknown(bothClubs(evidence) ? evidence : [], gap);
}

function reputationDirection(
  target: ClubReputationAssessment,
  other: ClubReputationAssessment,
): Exclude<ReputationStatus, 'conflicting' | 'unknown'> {
  // Rounded, so that 0.3 - 0.1 reaches a material difference of 0.2.
  const difference =
    Math.round((target.score - other.score) * 1_000_000) / 1_000_000;

  return Math.abs(difference) < target.methodology.materialDifference
    ? 'no_material_difference'
    : difference < 0
      ? 'target_materially_lower'
      : 'target_materially_higher';
}

export function sportingStatus(
  context:
    | Pick<RecommendationCompetitiveContext, 'comparison' | 'sportingBarrier'>
    | undefined,
  materialPointsPerGameDifference: number,
): SportingSignalStatus {
  if (!context || context.comparison.kind !== 'same_league') {
    return 'not_assessed';
  }

  if (context.sportingBarrier.status !== 'possible') {
    return context.sportingBarrier.status;
  }

  return Math.abs(context.comparison.pointsPerGameDifference) >=
    materialPointsPerGameDifference
    ? 'material_step_down'
    : 'minor_step_down';
}

function unknown(
  evidence: readonly unknown[],
  gap: OverridingGap | null,
): { status: 'unknown'; reason: FeasibilityGap } {
  return {
    status: 'unknown',
    reason:
      gap ?? (evidence.length > 0 ? 'no_current_evidence' : 'no_evidence'),
  };
}

// --- Policy ------------------------------------------------------------------

/** Destinations of a documented transfer since the last observed match. */
export function laterDocumentedClubIds(
  observed: Pick<RecommendationObservedClub, 'clubs' | 'lastAppearanceDate'>,
  transfers: readonly Cited<CompletedTransfer>[],
): string[] {
  const later = used(transfers)
    .filter(
      ({ completedDate, toClubId }) =>
        completedDate >= observed.lastAppearanceDate &&
        !observed.clubs.some(({ clubId }) => clubId === toClubId),
    )
    .map(({ toClubId }) => toClubId);

  return [...new Set(later)];
}

/**
 * The most recent observed club is taken as the selling club. An exclusion
 * is hard only when it covers every club that could be: evidence of a later
 * move can add a possible exclusion, but never lifts one.
 */
export function policyFlags(
  policy: RecruitmentPolicy | undefined,
  observed: Pick<RecommendationObservedClub, 'clubs' | 'lastAppearanceDate'>,
  transfers: readonly Cited<CompletedTransfer>[],
  fee: FeeComparisonStatus,
): Omit<PolicyFlag, 'statement'>[] {
  if (!policy) {
    return [];
  }

  const flags: Omit<PolicyFlag, 'statement'>[] = [];
  const excluded = new Set(policy.excludedSellingClubIds);
  const observedIds = observed.clubs.map(({ clubId }) => clubId);
  const matches = [
    ...observedIds,
    ...laterDocumentedClubIds(observed, transfers),
  ].filter((clubId) => excluded.has(clubId));

  if (observedIds.every((clubId) => excluded.has(clubId))) {
    flags.push({
      code: 'excluded_selling_club',
      strength: 'hard',
      clubIds: observedIds,
    });
  } else if (matches.length > 0) {
    flags.push({
      code: 'possible_excluded_selling_club',
      strength: 'indicative',
      clubIds: matches,
    });
  }

  if (policy.maxFeePerPlayerGbp !== null && fee !== 'within_estimate') {
    flags.push({
      code:
        fee === 'above_estimate'
          ? 'fee_estimate_above_cap'
          : fee === 'overlaps_budget'
            ? 'fee_estimate_overlaps_cap'
            : 'fee_cap_not_checked',
      strength: 'indicative',
      clubIds: [],
    });
  }

  return flags;
}

export function policyStatus(
  policy: RecruitmentPolicy | undefined,
  flags: readonly Pick<PolicyFlag, 'strength'>[],
): PolicyStatus {
  if (!policy) {
    return 'no_policy';
  }

  return flags.some((flag) => flag.strength === 'hard')
    ? 'would_be_excluded'
    : flags.length > 0
      ? 'needs_review'
      : 'no_restriction_found';
}
