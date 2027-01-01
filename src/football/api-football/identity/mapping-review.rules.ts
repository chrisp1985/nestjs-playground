import { createHash } from 'node:crypto';
import type {
  CanonicalPlayer,
  IdentityMapping,
  MappedEntity,
  MappingStatus,
} from './identity-mapping.types.js';

/*
 * Reviewing the open player mappings of a club, and approving the ones a
 * person selected. Pure: what is stored comes in, and nothing is decided
 * that the reviewer did not ask for.
 */

export const REVIEW_FILE_VERSION = 1;

type Pair = Pick<IdentityMapping, 'canonicalId' | 'providerId'>;

/** Another mapping of the same player, or of the same provider player. */
export interface CompetingMapping {
  playerId: string;
  name: string;
  providerId: string;
  providerName: string | null;
  status: MappingStatus;
}

/** One open mapping, as the reviewer sees it. */
export interface MappingReviewEntry {
  /** For the reviewer to set to "approve". Never set by the application. */
  decision: null;
  /** For the reviewer: what the approval rests on. */
  note: null;
  /** Whether it cannot be approved without a note. */
  noteRequired: boolean;
  /**
   * The approved ones among competingMappings. Unless empty, it cannot be
   * approved even with a note, until those are rejected.
   */
  blockedBy: CompetingMapping[];
  playerId: string;
  name: string;
  /** In the latest ingested lineup. */
  shirtNumber: string | null;
  providerId: string;
  providerName: string | null;
  /** Null when the provider gave none, or the suggestion did not look at it. */
  providerShirtNumber: number | null;
  status: MappingStatus;
  matchEvidence: Record<string, unknown>;
  /**
   * Whether the club mapping the evidence rests on is still approved. If not,
   * the squad or transfer that was compared may be another club's.
   */
  clubMappingApproved: boolean;
  /** When the mapping was last suggested or changed: the evidence can be old. */
  updatedAt: Date;
  competingMappings: CompetingMapping[];
  /** Ties a decision to exactly what is shown here. */
  reviewToken: string;
}

export interface MappingSelection {
  playerId: string;
  providerId: string;
  reviewToken: string;
  note: string | null;
}

export interface SelectionFile {
  clubId: string;
  selections: MappingSelection[];
}

export interface SelectionResult {
  playerId: string;
  providerId: string;
  /** Null when no such mapping is stored. */
  name: string | null;
  /** already_approved: by an earlier run, whose reviewer is kept. */
  outcome: 'valid' | 'already_approved' | 'refused';
  problems: string[];
  approvedBy: string | null;
}

/** How many players there are, by whether anybody approved a mapping. */
export interface MappedCounts {
  players: number;
  approved: number;
  withoutApprovedMapping: number;
  /** Of those without one; a player can have several open mappings. */
  awaitingReview: number;
}

export interface ClubMappingReview {
  club: { clubId: string; name: string; mappings: IdentityMapping[] };
  totals: { club: MappedCounts; allPlayers: MappedCounts };
  mappings: MappingReviewEntry[];
}

export interface BatchApproval {
  dryRun: boolean;
  clubId: string;
  reviewedBy: string;
  /** False if any selection is refused; then nothing is written. */
  accepted: boolean;
  /** Null when nothing was written. */
  batchId: string | null;
  /** Mappings approved by this run. */
  approved: number;
  results: SelectionResult[];
}

/** A review file that cannot be used as it is. */
export class ReviewFileError extends Error {
  constructor(message: string) {
    super(`The review file cannot be used: ${message}`);
    this.name = 'ReviewFileError';
  }
}

/**
 * Why a pair cannot be approved, or null. For one approval and for a batch.
 * `stored` has every mapping of the kind, whatever its status; `clubs` the
 * approved club mappings, which the evidence about a player rests on.
 */
export function approvalProblem(
  entity: MappedEntity,
  pair: Pair,
  note: string | null,
  stored: readonly IdentityMapping[],
  clubs: readonly IdentityMapping[],
): string | null {
  const other = stored.find(
    (item) => item.status === 'approved' && competes(item, pair),
  );

  if (other) {
    return `${entity} ${other.canonicalId} is already approved as ${other.providerId}; reject that mapping first`;
  }

  if (note !== null) {
    return null;
  }

  const current = stored.find((item) => samePair(item, pair));
  const reason =
    current?.status !== 'suggested'
      ? `is ${current?.status ?? 'not suggested'}`
      : entity === 'player' && !restsOnApprovedClub(current, clubs)
        ? 'was suggested through a club mapping that is not approved'
        : null;

  return (
    reason &&
    `${entity} ${pair.canonicalId} as ${pair.providerId} ${reason}: a note has to say what the approval rests on`
  );
}

/** Of the players given, or for null of all `total` players. */
export function countMapped(
  playerIds: readonly string[] | null,
  stored: readonly IdentityMapping[],
  total = playerIds?.length ?? 0,
): MappedCounts {
  const withStatus = (matches: (status: MappingStatus) => boolean) =>
    new Set(
      stored
        .filter(
          ({ canonicalId, status }) =>
            matches(status) &&
            (playerIds === null || playerIds.includes(canonicalId)),
        )
        .map(({ canonicalId }) => canonicalId),
    );
  const approved = withStatus((status) => status === 'approved');

  return {
    players: total,
    approved: approved.size,
    withoutApprovedMapping: total - approved.size,
    awaitingReview: [...withStatus(isOpen)].filter((id) => !approved.has(id))
      .length,
  };
}

/** The suggested and ambiguous mappings of these players, in their order. */
export function reviewEntries(
  players: readonly CanonicalPlayer[],
  stored: readonly IdentityMapping[],
  clubs: readonly IdentityMapping[],
): MappingReviewEntry[] {
  return players.flatMap((player) =>
    stored
      .filter(
        ({ canonicalId, status }) =>
          canonicalId === player.playerId && isOpen(status),
      )
      .map((mapping) => reviewEntry(player, mapping, stored, clubs)),
  );
}

function reviewEntry(
  player: CanonicalPlayer,
  mapping: IdentityMapping,
  stored: readonly IdentityMapping[],
  clubs: readonly IdentityMapping[],
): MappingReviewEntry {
  const { providerShirtNumber } = mapping.evidence;
  const shown = {
    playerId: player.playerId,
    name: player.name,
    shirtNumber: player.shirtNumber,
    providerId: mapping.providerId,
    providerName: mapping.providerName,
    providerShirtNumber:
      typeof providerShirtNumber === 'number' ? providerShirtNumber : null,
    status: mapping.status,
    matchEvidence: mapping.evidence,
    clubMappingApproved: restsOnApprovedClub(mapping, clubs),
    competingMappings: stored
      .filter(
        (other) => other.status !== 'rejected' && competes(other, mapping),
      )
      .map((other) => ({
        playerId: other.canonicalId,
        name: other.canonicalName,
        providerId: other.providerId,
        providerName: other.providerName,
        status: other.status,
      })),
  };

  return {
    decision: null,
    note: null,
    noteRequired:
      approvalProblem('player', mapping, null, [mapping], clubs) !== null,
    // Not part of the token: it follows from competingMappings, which is.
    blockedBy: shown.competingMappings.filter(
      ({ status }) => status === 'approved',
    ),
    ...shown,
    // Not part of the token: finding the same again changes nothing.
    updatedAt: mapping.updatedAt,
    reviewToken: createHash('sha256')
      .update(JSON.stringify(shown))
      .digest('hex'),
  };
}

/**
 * Judges every selected mapping against what is stored now. One that changed
 * since the report is refused: the reviewer decided on something else.
 */
export function assessSelections(
  selections: readonly MappingSelection[],
  players: readonly CanonicalPlayer[],
  stored: readonly IdentityMapping[],
  clubs: readonly IdentityMapping[],
): SelectionResult[] {
  const entries = reviewEntries(players, stored, clubs);

  return selections.map((selection) => {
    const { playerId, providerId, note, reviewToken } = selection;
    const pair = { canonicalId: playerId, providerId };
    const current = stored.find((item) => samePair(item, pair));
    const entry = entries.find(
      (item) => item.playerId === playerId && item.providerId === providerId,
    );
    const problems: string[] = [];

    if (
      selections.some(
        (other) =>
          other !== selection &&
          (other.playerId === playerId || other.providerId === providerId),
      )
    ) {
      problems.push(
        'the player or the provider player is selected more than once',
      );
    }

    if (current?.status !== 'approved') {
      if (entry?.reviewToken !== reviewToken) {
        problems.push(
          'the mapping is not open for this club, or changed since the report; create a new one',
        );
      }

      const problem = approvalProblem('player', pair, note, stored, clubs);

      if (problem) {
        problems.push(problem);
      }
    }

    return {
      playerId,
      providerId,
      name: current?.canonicalName ?? null,
      outcome:
        problems.length > 0
          ? 'refused'
          : current?.status === 'approved'
            ? 'already_approved'
            : 'valid',
      problems,
      approvedBy: current?.status === 'approved' ? current.reviewedBy : null,
    };
  });
}

/** The mappings a person marked in a report, validated. */
export function parseReviewFile(text: string): SelectionFile {
  let content: unknown;

  try {
    // Editors on Windows can add a byte order mark.
    content = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new ReviewFileError('it is not valid JSON in UTF-8');
  }

  const file = object(content, 'the file');

  if (file.version !== REVIEW_FILE_VERSION) {
    throw new ReviewFileError(`version must be ${REVIEW_FILE_VERSION}`);
  }

  if (!Array.isArray(file.mappings)) {
    throw new ReviewFileError('mappings must be an array');
  }

  const selections = file.mappings.flatMap((value: unknown, index) => {
    const at = `mappings[${index}]`;
    const entry = object(value, at);

    if (entry.decision === null) {
      return [];
    }

    if (entry.decision !== 'approve') {
      throw new ReviewFileError(`${at}.decision must be null or "approve"`);
    }

    if (entry.note !== null && typeof entry.note !== 'string') {
      throw new ReviewFileError(`${at}.note must be null or a string`);
    }

    return [
      {
        playerId: requiredText(entry.playerId, `${at}.playerId`),
        providerId: requiredText(entry.providerId, `${at}.providerId`),
        reviewToken: requiredText(entry.reviewToken, `${at}.reviewToken`),
        note: entry.note?.trim() || null,
      },
    ];
  });

  if (selections.length === 0) {
    throw new ReviewFileError('no mapping has the decision "approve"');
  }

  return {
    clubId: requiredText(object(file.club, 'club').clubId, 'club.clubId'),
    selections,
  };
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ReviewFileError(`${field} must be an object`);
  }

  return value as Record<string, unknown>;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ReviewFileError(`${field} must be a non-empty string`);
  }

  return value;
}

function isOpen(status: MappingStatus): boolean {
  return status === 'suggested' || status === 'ambiguous';
}

/** Evidence that does not name its club cannot be checked, so it does not. */
function restsOnApprovedClub(
  { evidence }: IdentityMapping,
  clubs: readonly IdentityMapping[],
): boolean {
  return clubs.some(
    ({ canonicalId, providerId, status }) =>
      status === 'approved' &&
      canonicalId === evidence.observedClubId &&
      providerId === evidence.providerClubId,
  );
}

function samePair(one: Pair, other: Pair): boolean {
  return (
    one.canonicalId === other.canonicalId && one.providerId === other.providerId
  );
}

/** The same identity on one side, and another on the other side. */
function competes(one: Pair, other: Pair): boolean {
  return (
    (one.canonicalId === other.canonicalId) !==
    (one.providerId === other.providerId)
  );
}
