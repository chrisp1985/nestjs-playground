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
  type RecruitmentEvidenceRecords,
} from './recruitment-evidence.types.js';

const PROVIDER = 'api-football';

/**
 * Latest transfers given for a player. The rules use only the latest one, and
 * quote ten records of all sources together: this leaves room for the others.
 */
export const MAX_TRANSFERS_PER_PLAYER = 5;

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
 * Completed transfers the provider still lists, latest first. A move from a
 * club to itself is none. The destination is null without an approved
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
  e.transfer_type AS type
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
  AND e.transfer_date <= (e.last_observed_at AT TIME ZONE 'UTC')::date
  AND (
    e.to_provider_club_id IS NULL
    OR e.from_provider_club_id IS DISTINCT FROM e.to_provider_club_id
  )
ORDER BY e.transfer_date DESC, e.evidence_id`;

interface StoredTransfer {
  playerId: string;
  toClubId: string | null;
  completedDate: string;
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
      const [datesOfBirth, transfers]: [unknown[], StoredTransfer[]] =
        await Promise.all([
          this.dataSource.query(STORED_DATES_OF_BIRTH_SQL, parameters),
          this.dataSource.query(STORED_TRANSFERS_SQL, parameters),
        ]);

      return {
        ...noRecruitmentEvidence(),
        datesOfBirth: this.valid(datesOfBirth, playerDateOfBirth),
        completedTransfers: this.valid(
          usableTransfers(transfers),
          completedTransfer,
        ),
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
export function usableTransfers<T extends StoredTransfer>(
  transfers: readonly T[],
): T[] {
  const byPlayer = new Map<string, T[]>();

  for (const transfer of transfers) {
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
