import type {
  CompletedTransfer,
  CompletedTransferType,
} from '../recruitment-evidence/recruitment-evidence.types.js';

/*
 * Where the latest documented transfers leave a player. Pure.
 *
 * Transfers are dated by day, so several of one day have no given order. One
 * is worked out only from the clubs, and only within one source: B to A and A
 * to C on one day end at C. Nothing is guessed. A missing origin, a gap, a
 * fork or a club visited twice leaves the destination open, and so do sources
 * that end at different clubs.
 */

type Move = Pick<
  CompletedTransfer,
  'source' | 'fromClubId' | 'toClubId' | 'completedDate' | 'type'
>;

/**
 * - signing: the player joined the club, on loan or not. A move of a type
 *   that is not stated counts as one.
 * - loan_return: a loan elsewhere ended; the club signed nobody.
 * - disputed: records of the same arrival disagree on which it was.
 */
export type ArrivalKind = 'signing' | 'loan_return' | 'disputed';

/**
 * Sources can date one loan return differently. HEURISTIC, NOT CALIBRATED, and
 * part of the ranking policy: change its version with it.
 */
export const SAME_RETURN_MAX_DAYS = 30;

export type LatestMove<T extends Move> = {
  completedDate: string;
  /** Every transfer documented on that day. */
  sameDay: T[];
} & (
  | {
      status: 'resolved';
      toClubId: string;
      kind: ArrivalKind;
      /** The transfers of the day that reached the club; at least one. */
      arrivals: T[];
      /**
       * After a loan return, the latest earlier transfers that brought the
       * player to the club other than on or from a loan. Empty when none is
       * documented. What may be the same return, dated differently, is left out.
       */
      signings: T[];
      /**
       * Where the arrivals are of an unstated type: slightly earlier records of
       * a loan return that they may repeat, which make it a loan return.
       */
      returns: T[];
    }
  | {
      status: 'unresolved';
      /** Whether each source gives one destination, but not the same. */
      sourcesDisagree: boolean;
    }
);

/** Null without a transfer. Give it no record dated after the assessment. */
export function latestMove<T extends Move>(
  transfers: readonly T[],
): LatestMove<T> | null {
  const completedDate = latestDate(transfers);

  if (completedDate === undefined) {
    return null;
  }

  const sameDay = transfers.filter(
    (item) => item.completedDate === completedDate,
  );
  const destinations = [...new Set(sameDay.map((item) => item.source))].map(
    (source) => finalClub(sameDay.filter((item) => item.source === source)),
  );
  const [toClubId] = destinations;

  if (toClubId === null || new Set(destinations).size > 1) {
    return {
      status: 'unresolved',
      completedDate,
      sameDay,
      sourcesDisagree: !destinations.includes(null),
    };
  }

  const arrivals = sameDay.filter((item) => item.toClubId === toClubId);
  const returns = returnsBefore(transfers, arrivals);
  const kind = arrivalKind([...arrivals, ...returns].map((item) => item.type));

  return {
    status: 'resolved',
    completedDate,
    sameDay,
    toClubId,
    kind,
    arrivals,
    signings: kind === 'signing' ? [] : signingsBefore(transfers, arrivals),
    returns,
  };
}

/**
 * Where one source's transfers of one day end; null when that is not certain.
 * Several to the same club need no order.
 */
function finalClub(moves: readonly Move[]): string | null {
  const destinations = new Set(moves.map((item) => item.toClubId));

  if (destinations.size === 1) {
    return moves[0].toClubId;
  }

  const next = new Map<string, string>();
  const reached = new Set<string>();

  for (const { fromClubId, toClubId } of moves) {
    if (fromClubId === null) {
      return null;
    }

    // The same transfer again, perhaps with another type.
    if (next.get(fromClubId) === toClubId) {
      continue;
    }

    // Left twice, or reached twice: no one order.
    if (next.has(fromClubId) || reached.has(toClubId)) {
      return null;
    }

    next.set(fromClubId, toClubId);
    reached.add(toClubId);
  }

  const starts = [...next.keys()].filter((clubId) => !reached.has(clubId));

  // None is a circle, several are separate moves.
  if (starts.length !== 1) {
    return null;
  }

  let club = starts[0];
  let steps = 0;

  for (let to = next.get(club); to !== undefined; to = next.get(club)) {
    club = to;
    steps++;
  }

  // Else a circle of other clubs is left over.
  return steps === next.size ? club : null;
}

function arrivalKind(types: readonly CompletedTransferType[]): ArrivalKind {
  if (!types.includes('loan_return')) {
    return 'signing';
  }

  return types.some((type) => type === 'permanent' || type === 'loan')
    ? 'disputed'
    : 'loan_return';
}

/**
 * Whether two arrivals at a club, one recorded as a loan return and one of an
 * unstated type, may be the same return: from different sources, close in time,
 * not known to come from different clubs, and without a documented departure in
 * between. One source's records are separate moves; its departures to clubs
 * that could not be identified are not seen here.
 */
function mayBeSameReturn(
  earlier: Move,
  later: Move,
  transfers: readonly Move[],
): boolean {
  return (
    earlier.source !== later.source &&
    earlier.toClubId === later.toClubId &&
    (Date.parse(later.completedDate) - Date.parse(earlier.completedDate)) /
      86_400_000 <=
      SAME_RETURN_MAX_DAYS &&
    (earlier.fromClubId === null ||
      later.fromClubId === null ||
      earlier.fromClubId === later.fromClubId) &&
    !transfers.some(
      (item) =>
        item.fromClubId === earlier.toClubId &&
        item.completedDate >= earlier.completedDate &&
        item.completedDate <= later.completedDate,
    )
  );
}

/** Earlier records of a loan return that these unstated arrivals may repeat. */
function returnsBefore<T extends Move>(
  transfers: readonly T[],
  arrivals: readonly T[],
): T[] {
  return arrivals.every((item) => item.type === 'not_stated')
    ? transfers.filter(
        (item) =>
          item.type === 'loan_return' &&
          item.completedDate < arrivals[0].completedDate &&
          arrivals.every((arrival) =>
            mayBeSameReturn(item, arrival, transfers),
          ),
      )
    : [];
}

function signingsBefore<T extends Move>(
  transfers: readonly T[],
  arrivals: readonly T[],
): T[] {
  const [{ toClubId, completedDate }] = arrivals;
  const signings = transfers.filter(
    (item) =>
      item.toClubId === toClubId &&
      item.completedDate < completedDate &&
      (item.type === 'permanent' ||
        (item.type === 'not_stated' &&
          !arrivals.some((arrival) =>
            mayBeSameReturn(item, arrival, transfers),
          ))),
  );
  const latest = latestDate(signings);

  return signings.filter((item) => item.completedDate === latest);
}

function latestDate(transfers: readonly Move[]): string | undefined {
  return transfers
    .map((item) => item.completedDate)
    .toSorted()
    .at(-1);
}
