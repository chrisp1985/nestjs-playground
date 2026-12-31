import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  completedTransfer,
  playerDateOfBirth,
} from './recruitment-evidence.file.js';
import {
  RecruitmentEvidenceSource,
  type RecruitmentEvidenceQuery,
} from './recruitment-evidence.source.js';
import {
  noRecruitmentEvidence,
  type CompletedTransferType,
  type RecruitmentEvidenceRecords,
  type WithheldTransfer,
} from './recruitment-evidence.types.js';

const PROVIDER = 'api-football';

/**
 * Latest transfers given for a player. One more than the rules quote of all
 * sources together (MAX_CITED_RECORDS), so that they make the cut, by date,
 * and report it.
 */
export const MAX_TRANSFERS_PER_PLAYER = 11;

/** The table does not exist: db/init/13-api-football-evidence.sql is not applied. */
const UNDEFINED_TABLE = '42P01';

export const STORED_DATES_OF_BIRTH_SQL = `
SELECT
  'api-football:date-of-birth:' || e.evidence_id AS "recordId",
  e.source,
  e.reference,
  to_char(e.last_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "asOfDate",
  p.player_id AS "playerId",
  to_char(e.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth"
FROM football_player_birth_evidence e
JOIN football_player_identity_mappings p
  ON p.provider = e.provider
  AND p.provider_player_id = e.provider_player_id
  AND p.status = 'approved'
WHERE e.provider = $1 AND p.player_id = ANY($2::text[])
ORDER BY e.evidence_id`;

/**
 * Completed transfers the provider still lists, latest first, and those it
 * gives no usable date for. A move from a club to itself is none. The destination is null without an approved
 * mapping; an unmapped origin is, too, which the record allows.
 */
export const STORED_TRANSFERS_SQL = `
SELECT
  'api-football:transfer:' || e.evidence_id AS "recordId",
  e.source,
  e.reference,
  to_char(e.last_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "asOfDate",
  p.player_id AS "playerId",
  origin.club_id AS "fromClubId",
  destination.club_id AS "toClubId",
  to_char(e.transfer_date, 'YYYY-MM-DD') AS "completedDate",
  e.transfer_type AS type,
  e.provider_type AS "providerType"
FROM football_player_transfer_evidence e
JOIN football_player_identity_mappings p
  ON p.provider = e.provider
  AND p.provider_player_id = e.provider_player_id
  AND p.status = 'approved'
LEFT JOIN football_club_identity_mappings origin
  ON origin.provider = e.provider
  AND origin.provider_club_id = e.from_provider_club_id
  AND origin.status = 'approved'
LEFT JOIN football_club_identity_mappings destination
  ON destination.provider = e.provider
  AND destination.provider_club_id = e.to_provider_club_id
  AND destination.status = 'approved'
WHERE e.provider = $1
  AND p.player_id = ANY($2::text[])
  AND e.withdrawn_at IS NULL
  AND (
    e.transfer_date IS NULL
    OR e.transfer_date <= (e.last_observed_at AT TIME ZONE 'UTC')::date
  )
  AND (
    e.to_provider_club_id IS NULL
    OR e.from_provider_club_id IS DISTINCT FROM e.to_provider_club_id
  )
ORDER BY e.transfer_date DESC NULLS LAST, e.evidence_id`;

type StoredTransfer = WithheldTransfer;

interface TypedTransfer {
  type: CompletedTransferType;
  /** The provider's own text. */
  providerType: string | null;
}

/** How the provider may word the end of a loan, in lower case. */
const LOAN_RETURNS = ['back from loan', 'return from loan', 'end of loan'];

/**
 * Tells a loan return, which is stored as not_stated beside the provider's
 * text. Read from that text here, so it also holds for what was stored before,
 * and only where the text says so.
 */
export function withLoanReturns<T extends TypedTransfer>({
  providerType,
  ...transfer
}: T): Omit<T, 'providerType'> {
  return transfer.type === 'not_stated' &&
    LOAN_RETURNS.includes(providerType?.trim().toLowerCase() ?? '')
    ? { ...transfer, type: 'loan_return' }
    : transfer;
}

/**
 * Serves the evidence that was ingested from API-Football, for approved
 * mappings only. Reads the database and never the provider. Without anything
 * ingested, or before the migration, it finds nothing.
 */
@Injectable()
export class ApiFootballRecruitmentEvidenceSource extends RecruitmentEvidenceSource {
  private readonly logger = new Logger(
    ApiFootballRecruitmentEvidenceSource.name,
  );

  constructor(
    @Inject(DataSource)
    private readonly dataSource: Pick<DataSource, 'query'>,
  ) {
    super();
  }

  async findEvidence({
    playerIds,
  }: RecruitmentEvidenceQuery): Promise<RecruitmentEvidenceRecords> {
    const parameters = [PROVIDER, [...playerIds]];

    try {
      const [datesOfBirth, transfers]: [
        unknown[],
        (StoredTransfer & TypedTransfer)[],
      ] = await Promise.all([
        this.dataSource.query(STORED_DATES_OF_BIRTH_SQL, parameters),
        this.dataSource.query(STORED_TRANSFERS_SQL, parameters),
      ]);

      return {
        ...noRecruitmentEvidence(),
        datesOfBirth: this.valid(datesOfBirth, playerDateOfBirth),
        completedTransfers: this.valid(
          usableTransfers(transfers).map(withLoanReturns),
          completedTransfer,
        ),
        withheldTransfers: withheldTransfers(transfers),
      };
    } catch (error: unknown) {
      if (!isUndefinedTable(error)) {
        throw error;
      }

      this.logger.warn(
        'The API-Football evidence tables do not exist, so none is used. Apply db/init/13-api-football-evidence.sql to create them.',
      );

      return noRecruitmentEvidence();
    }
  }

  /** Held to the same rules as the records of a file. */
  private valid<T>(
    rows: readonly unknown[],
    read: (value: unknown, field: string, issues: string[]) => T | null,
  ): T[] {
    return rows.flatMap((row) => {
      const issues: string[] = [];
      const record = read(row, 'stored record', issues);

      if (record === null) {
        this.logger.warn(
          `Left out an API-Football record: ${issues.join('; ')}`,
        );
      }

      return record === null ? [] : [record];
    });
  }
}

/**
 * The latest transfers of each player, or none at all if the destination of
 * their latest is not mapped: an earlier move would then pass for the latest,
 * and hide a recent signing.
 */
export function usableTransfers<
  T extends Pick<StoredTransfer, 'playerId' | 'toClubId' | 'completedDate'>,
>(transfers: readonly T[]): T[] {
  const byPlayer = new Map<string, (T & { completedDate: string })[]>();

  for (const transfer of transfers.filter(isDated)) {
    const listed = byPlayer.get(transfer.playerId) ?? [];

    byPlayer.set(transfer.playerId, [...listed, transfer]);
  }

  return [...byPlayer.values()].flatMap((listed) => {
    const latest = listed
      .map(({ completedDate }) => completedDate)
      .toSorted()
      .at(-1);
    const latestIsMapped = listed
      .filter(({ completedDate }) => completedDate === latest)
      .every(({ toClubId }) => toClubId !== null);

    return latestIsMapped
      ? listed
          .filter(({ toClubId }) => toClubId !== null)
          .toSorted((a, b) =>
            a.completedDate < b.completedDate
              ? 1
              : a.completedDate > b.completedDate
                ? -1
                : 0,
          )
          .slice(0, MAX_TRANSFERS_PER_PLAYER)
      : [];
  });
}

function isDated<T extends { completedDate: string | null }>(
  transfer: T,
): transfer is T & { completedDate: string } {
  return transfer.completedDate !== null;
}

/** The transfers that usableTransfers does not give. */
export function withheldTransfers(
  transfers: readonly StoredTransfer[],
): WithheldTransfer[] {
  const given = new Set(usableTransfers(transfers));

  return transfers
    .filter((transfer) => !given.has(transfer))
    .map(
      ({
        recordId,
        source,
        playerId,
        fromClubId,
        toClubId,
        completedDate,
      }) => ({
        recordId,
        source,
        playerId,
        fromClubId,
        toClubId,
        completedDate,
      }),
    );
}

function isUndefinedTable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'driverError' in error &&
    typeof error.driverError === 'object' &&
    error.driverError !== null &&
    'code' in error.driverError &&
    error.driverError.code === UNDEFINED_TABLE
  );
}
