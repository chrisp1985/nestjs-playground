import type { RecommendationCompetitiveContext } from '../competitive-context/competitive-context.dto.js';
import { methodologyKey } from '../recruitment-evidence/recruitment-evidence.file.js';
import type {
  AvailabilityReport,
  ClubReputationAssessment,
  ClubRivalry,
  CompletedTransfer,
  EvidenceProvenance,
  TransferFeeEstimate,
  WithheldTransfer,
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
import { latestMove, type LatestMove } from './transfer-sequence.js';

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
  'lookup_failed' | 'ambiguous_club' | 'later_transfer_unidentified'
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

/**
 * The transfers of the latest day are used, however old they are, and after a
 * loan return the signing it leads back to as well.
 */
export function citeTransfers(
  records: readonly CompletedTransfer[],
  assessedOn: string,
): Cited<CompletedTransfer>[] {
  const move = latestMove(
    records.filter((record) => record.asOfDate <= assessedOn),
  );
  const relevant = new Set(
    move && [
      ...move.sameDay,
      ...(move.status === 'resolved'
        ? [...move.signings, ...move.returns]
        : []),
    ],
  );

  return records.map((record) => ({
    ...record,
    use:
      record.asOfDate > assessedOn
        ? 'future_dated'
        : relevant.has(record)
          ? 'used'
          : 'superseded',
  }));
}

/**
 * The transfers to consider when there are more than `max`: those with the
 * latest completion, so that an older move never passes for the latest one
 * because its record is newer.
 */
export function latestTransfers(
  records: readonly CompletedTransfer[],
  assessedOn: string,
  max: number,
): CompletedTransfer[] {
  const known = (item: CompletedTransfer) => item.asOfDate <= assessedOn;

  // Stable, so equal dates stay in the order of mostRecentFirst.
  return mostRecentFirst(records)
    .toSorted(
      (a, b) =>
        Number(known(b)) - Number(known(a)) ||
        Number(b.completedDate > a.completedDate) -
          Number(b.completedDate < a.completedDate),
    )
    .slice(0, max);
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
    return { ...unknownFinding(evidence, gap), ...context };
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
    : unknownFinding(evidence, gap);
}

/**
 * Most recent first and undated ones last, so that a cut never loses the
 * latest: whether that one goes to a known club decides where the player is.
 */
export function citeWithheld(
  transfers: readonly WithheldTransfer[],
): WithheldTransfer[] {
  const key = ({ completedDate, recordId }: WithheldTransfer) =>
    [completedDate ?? '', recordId] as const;

  return transfers
    .toSorted((a, b) => {
      const [[dateA, idA], [dateB, idB]] = [key(a), key(b)];

      return dateA !== dateB ? (dateA > dateB ? -1 : 1) : idA < idB ? -1 : 1;
    })
    .slice(0, MAX_CITED_RECORDS);
}

/** Date of the latest dated transfer to a club that could not be identified. */
export function latestUnidentifiedDate(
  withheld: readonly WithheldTransfer[],
): string | null {
  return (
    withheld
      .flatMap(({ toClubId, completedDate }) =>
        toClubId === null && completedDate !== null ? [completedDate] : [],
      )
      .toSorted()
      .at(-1) ?? null
  );
}

/**
 * The gap that a transfer to an unidentified club leaves, if it is as late as
 * the latest known one, or later: where the player is now is then not known.
 */
export function unidentifiedTransferGap(
  evidence: readonly Cited<CompletedTransfer>[],
  withheld: readonly WithheldTransfer[],
): Extract<OverridingGap, 'later_transfer_unidentified'> | null {
  const move = latestDocumentedMove(evidence);
  const date = latestUnidentifiedDate(withheld);

  return date !== null && (move === null || date >= move.completedDate)
    ? 'later_transfer_unidentified'
    : null;
}

/** Where the quoted transfers leave the player; null without a current one. */
export function latestDocumentedMove(
  evidence: readonly Cited<CompletedTransfer>[],
): LatestMove<Cited<CompletedTransfer>> | null {
  return latestMove(evidence.filter((item) => item.use !== 'future_dated'));
}

/**
 * A loan return is no signing: after one, only a documented signing by the
 * same club within the window makes the transfer recent. The date is certain
 * even where the destination is not, so an old one is old either way.
 *
 * With a later transfer to an unidentified club, the known ones are quoted but
 * do not say where the player is. A recent one then needs review. After an old
 * one the finding is unknown, as it is without any known transfer: a date alone
 * does not show a signing, which may have been a loan return.
 */
export function recentTransferFinding(
  evidence: readonly Cited<CompletedTransfer>[],
  assessedOn: string,
  windowDays: number,
  gap: OverridingGap | null,
): Finding<RecentTransferStatus> {
  const move = latestDocumentedMove(evidence);

  const recent = (date: string) => daysBetween(date, assessedOn) <= windowDays;

  if (
    gap === 'later_transfer_unidentified' &&
    move !== null &&
    recent(move.completedDate)
  ) {
    return { status: 'conflicting', reason: gap };
  }

  if (gap !== null || move === null) {
    return unknownFinding(evidence, gap);
  }

  const status = (): RecentTransferStatus => {
    if (!recent(move.completedDate)) {
      return 'older_transfer';
    }

    if (move.status === 'unresolved') {
      return 'conflicting';
    }

    if (
      move.kind === 'signing' ||
      move.signings.some((item) => recent(item.completedDate))
    ) {
      return 'recent_transfer';
    }

    return move.kind === 'disputed' ? 'conflicting' : 'loan_return';
  };

  return { status: status(), reason: null };
}

export function availabilityFinding(
  evidence: readonly Cited<AvailabilityReport>[],
  gap: OverridingGap | null,
): Finding<AvailabilityStatus> {
  const reports = new Set(used(evidence).map((item) => item.availability));

  if (gap !== null || reports.size === 0) {
    return unknownFinding(evidence, gap);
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
  return unknownFinding(bothClubs(evidence) ? evidence : [], gap);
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

export function unknownFinding(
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

/**
 * Whether an observed appearance contradicts a transfer: only one on a later
 * day does. A transfer has a date and no time, so on the day of the last
 * appearance the order is not known. The transfer then stands, because an
 * appearance for the old club earlier that day is consistent with it.
 */
function standsAfter(
  { completedDate }: Pick<CompletedTransfer, 'completedDate'>,
  {
    lastAppearanceDate,
  }: Pick<RecommendationObservedClub, 'lastAppearanceDate'>,
): boolean {
  return completedDate >= lastAppearanceDate;
}

/**
 * Clubs, other than those observed, that a transfer on or after the day of the
 * last observed match may have taken the player to: the one it ends at, or
 * every one of that day when that is open.
 */
export function laterDocumentedClubIds(
  observed: Pick<RecommendationObservedClub, 'clubs' | 'lastAppearanceDate'>,
  transfers: readonly Cited<CompletedTransfer>[],
): string[] {
  const move = latestDocumentedMove(transfers);

  if (!move || !standsAfter(move, observed)) {
    return [];
  }

  const clubIds =
    move.status === 'resolved'
      ? [move.toClubId]
      : move.sameDay.map(({ toClubId }) => toClubId);

  return [...new Set(clubIds)].filter(
    (id) => !observed.clubs.some(({ clubId }) => clubId === id),
  );
}

/**
 * Whether the player is documented as already at this club: their latest
 * transfer ends there, whatever its type, and no later appearance contradicts
 * it. An unresolved destination never says so. Appearances are those of the
 * requested season: one in a later season is not seen here.
 */
export function documentedAtClub(
  clubId: string,
  observed: Pick<RecommendationObservedClub, 'lastAppearanceDate'>,
  transfers: readonly Cited<CompletedTransfer>[],
): boolean {
  const move = latestDocumentedMove(transfers);

  return (
    move?.status === 'resolved' &&
    move.toClubId === clubId &&
    standsAfter(move, observed)
  );
}

/**
 * Whether the player is documented as this club's own, and lent out this
 * season. Anything short of that keeps them in. All of it has to hold:
 *
 * - Their latest transfer is a loan from this club, by every record of it.
 * - It was made since the last 1 July. The evidence never says when a loan
 *   ends, and by then one made earlier may have, or have become a purchase.
 *   Even so the loan is inferred to be running, not confirmed.
 * - They were last observed before the loan, or at the borrowing club alone.
 * - The club is documented to own them: see documentedOwner.
 */
export function documentedOnLoanFrom(
  clubId: string,
  observed: Pick<RecommendationObservedClub, 'clubs' | 'lastAppearanceDate'>,
  transfers: readonly Cited<CompletedTransfer>[],
  withheld: readonly WithheldTransfer[],
  assessedOn: string,
): boolean {
  const loan = latestDocumentedMove(transfers);

  return (
    loan?.status === 'resolved' &&
    loan.arrivals.every((item) => isLoanFrom(clubId, item)) &&
    loan.completedDate >= seasonStart(assessedOn) &&
    (standsAfter(loan, observed) ||
      observed.clubs.every((club) => club.clubId === loan.toClubId)) &&
    documentedOwner(clubId, transfers, withheld)
  );
}

function isLoanFrom(clubId: string, item: CompletedTransfer): boolean {
  return item.type === 'loan' && item.fromClubId === clubId;
}

/** The last 1 July: loans in the leagues covered run to the end of June. */
function seasonStart(date: string): string {
  const year = Number(date.slice(0, 4));

  return `${date.slice(5) >= '07-01' ? year : year - 1}-07-01`;
}

/**
 * Whether a club that lent a player out is documented to have signed them
 * before, and nothing held puts that in doubt. Its loans are looked past, and
 * so are returns from them, or from departures that may have been loans: a borrowed player can be lent on, and return, too.
 * Withheld transfers count like the others here, to whatever club they go.
 *
 * - The latest other transfer brought them to the club, and not on loan.
 * - So it does by every source with a transfer to or from the club, or from a
 *   club it does not identify. One that ends in a loan to the club, or in a
 *   departure, disagrees, however it dates it.
 * - None is undated, as that one may be the latest.
 * - Neither list is cut short, as what is left out may disagree.
 */
function documentedOwner(
  clubId: string,
  transfers: readonly Cited<CompletedTransfer>[],
  withheld: readonly WithheldTransfer[],
): boolean {
  if (
    transfers.length >= MAX_CITED_RECORDS ||
    withheld.length >= MAX_CITED_RECORDS ||
    withheld.some((item) => item.completedDate === null)
  ) {
    return false;
  }

  const history = [
    ...transfers.filter((item) => item.use !== 'future_dated'),
    ...withheld.map((item) => ({
      ...item,
      toClubId: item.toClubId ?? `unidentified:${item.recordId}`,
      completedDate: item.completedDate!,
      type: 'not_stated' as const,
    })),
  ];
  // Nobody returns from a sale; from a move of an unstated type, perhaps.
  const departures = history.filter(
    (item) => item.fromClubId === clubId && item.type !== 'permanent',
  );
  const lentOut = (item: (typeof history)[number]) =>
    item.type === 'loan' && item.fromClubId === clubId;
  // A return can be recorded without saying so, or where it was from.
  const isReturn = (item: (typeof history)[number]) =>
    item.toClubId === clubId &&
    (item.type === 'loan_return' ||
      (item.type === 'not_stated' &&
        departures.some(
          (departure) =>
            departure.completedDate <= item.completedDate &&
            (item.fromClubId === null ||
              item.fromClubId === departure.toClubId),
        )));
  const others = history.filter((item) => !lentOut(item) && !isReturn(item));
  const endsInSigning = (items: typeof others) => {
    const move = latestMove(items);

    return (
      move?.status === 'resolved' &&
      move.toClubId === clubId &&
      move.arrivals.every((item) => item.type !== 'loan')
    );
  };
  const sources = new Set(
    others
      .filter(
        (item) =>
          item.fromClubId === null ||
          item.fromClubId === clubId ||
          item.toClubId === clubId,
      )
      .map((item) => item.source),
  );

  return (
    endsInSigning(others) &&
    [...sources].every((source) =>
      endsInSigning(others.filter((item) => item.source === source)),
    )
  );
}

/**
 * The most recent observed club is taken as the selling club. An exclusion
 * is hard only when it covers every club that could be: evidence of a later
 * move can add a possible exclusion, but never lifts one.
 */
export function policyFlags(
  policy: RecruitmentPolicy | undefined,
  observed: Pick<RecommendationObservedClub, 'clubs'>,
  /** See laterDocumentedClubIds. */
  laterClubIds: readonly string[],
  fee: FeeComparisonStatus,
): Omit<PolicyFlag, 'statement'>[] {
  if (!policy) {
    return [];
  }

  const flags: Omit<PolicyFlag, 'statement'>[] = [];
  const excluded = new Set(policy.excludedSellingClubIds);
  const observedIds = observed.clubs.map(({ clubId }) => clubId);
  const matches = [...observedIds, ...laterClubIds].filter((clubId) =>
    excluded.has(clubId),
  );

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
