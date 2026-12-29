import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import {
  API_FOOTBALL_PROVIDER,
  API_FOOTBALL_SOURCE,
} from '../api-football.types.js';
import type { TransferEntry } from './evidence.mapper.js';

/** How storing one record went. */
export type StoredOutcome = 'imported' | 'updated' | 'unchanged';

export interface ObservedFrom {
  reference: string;
  observedAt: Date;
}

export interface DateOfBirthOutcome {
  outcome: StoredOutcome;
  /** Other dates the provider gave before, which are kept. */
  otherDates: string[];
}

export interface TransferHistoryOutcome {
  entries: { entry: TransferEntry; outcome: StoredOutcome }[];
  /** Entries the provider listed before and no longer does. */
  withdrawn: number;
  /**
   * Set when nothing was listed for a player who has transfers stored, which
   * is more likely a fault than a withdrawal of them all: they were kept.
   */
  keptDespiteEmptyListing: number;
}

export interface MappedPlayer {
  playerId: string;
  name: string;
  providerPlayerId: string;
  lastIngestedAt: Date | null;
}

export type ImageType = 'player_photo' | 'club_badge';

/**
 * Stores provider evidence, under the provider's own ids. Storing the same
 * observation again changes nothing but the time it was last observed, and no
 * claim is ever overwritten by a different one.
 */
@Injectable()
export class EvidenceRepository {
  constructor(
    @Inject(DataSource)
    private readonly dataSource: DataSource,
  ) {}

  /** Approved mappings, those never or longest ago ingested first. */
  async findApprovedPlayers(
    playerIds: readonly string[] | null,
  ): Promise<MappedPlayer[]> {
    return this.dataSource.query(
      `SELECT
        m.player_id AS "playerId",
        p.name,
        m.provider_player_id AS "providerPlayerId",
        m.last_ingested_at AS "lastIngestedAt"
      FROM football_player_identity_mappings m
      JOIN football_players p ON p.player_id = m.player_id
      WHERE m.provider = $1
        AND m.status = 'approved'
        AND ($2::text[] IS NULL OR m.player_id = ANY($2))
      ORDER BY m.last_ingested_at NULLS FIRST, m.player_id`,
      [API_FOOTBALL_PROVIDER, playerIds],
    );
  }

  async markIngested(
    { playerId, providerPlayerId }: MappedPlayer,
    at: Date,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE football_player_identity_mappings
      SET last_ingested_at = $4
      WHERE provider = $1 AND provider_player_id = $2 AND player_id = $3`,
      [API_FOOTBALL_PROVIDER, providerPlayerId, playerId, at],
    );
  }

  async saveDateOfBirth(
    providerPlayerId: string,
    dateOfBirth: string,
    { reference, observedAt }: ObservedFrom,
  ): Promise<DateOfBirthOutcome> {
    return this.dataSource.transaction(async (manager) => {
      await lockPlayer(manager, providerPlayerId);

      const [{ inserted }]: { inserted: boolean }[] = await manager.query(
        `INSERT INTO football_player_birth_evidence AS stored (
          provider, provider_player_id, date_of_birth, source, reference,
          first_observed_at, last_observed_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $6)
        ON CONFLICT (provider, provider_player_id, date_of_birth) DO UPDATE SET
          reference = EXCLUDED.reference,
          last_observed_at = GREATEST(
            stored.last_observed_at, EXCLUDED.last_observed_at
          )
        RETURNING (xmax = 0) AS inserted`,
        [
          API_FOOTBALL_PROVIDER,
          providerPlayerId,
          dateOfBirth,
          API_FOOTBALL_SOURCE,
          reference,
          observedAt,
        ],
      );
      const others: { date: string }[] = await manager.query(
        `SELECT to_char(date_of_birth, 'YYYY-MM-DD') AS date
        FROM football_player_birth_evidence
        WHERE provider = $1
          AND provider_player_id = $2
          AND date_of_birth <> $3
        ORDER BY date_of_birth`,
        [API_FOOTBALL_PROVIDER, providerPlayerId, dateOfBirth],
      );

      return {
        outcome: inserted ? 'imported' : 'unchanged',
        otherDates: others.map(({ date }) => date),
      };
    });
  }

  /** The complete history as listed: what it lacks is marked as withdrawn. */
  async saveTransferHistory(
    providerPlayerId: string,
    entries: readonly TransferEntry[],
    { reference, observedAt }: ObservedFrom,
    providerUpdatedAt: Date | null,
  ): Promise<TransferHistoryOutcome> {
    return this.dataSource.transaction(async (manager) => {
      await lockPlayer(manager, providerPlayerId);

      const stored: {
        entryKey: string;
        fromName: string | null;
        toName: string | null;
        withdrawn: boolean;
      }[] = await manager.query(
        `SELECT
          entry_key AS "entryKey",
          from_provider_club_name AS "fromName",
          to_provider_club_name AS "toName",
          withdrawn_at IS NOT NULL AS withdrawn
        FROM football_player_transfer_evidence
        WHERE provider = $1 AND provider_player_id = $2`,
        [API_FOOTBALL_PROVIDER, providerPlayerId],
      );
      const byKey = new Map(stored.map((row) => [row.entryKey, row]));
      const listed = new Set(entries.map(({ entryKey }) => entryKey));
      const missing = stored.filter(
        ({ entryKey, withdrawn }) => !withdrawn && !listed.has(entryKey),
      );

      if (entries.length === 0) {
        return {
          entries: [],
          withdrawn: 0,
          keptDespiteEmptyListing: missing.length,
        };
      }

      for (const entry of entries) {
        await upsertTransfer(manager, providerPlayerId, entry, {
          reference,
          observedAt,
          providerUpdatedAt,
        });
      }

      await manager.query(
        `UPDATE football_player_transfer_evidence
        SET withdrawn_at = $4
        WHERE provider = $1
          AND provider_player_id = $2
          AND entry_key = ANY($3::text[])`,
        [
          API_FOOTBALL_PROVIDER,
          providerPlayerId,
          missing.map(({ entryKey }) => entryKey),
          observedAt,
        ],
      );

      return {
        entries: entries.map((entry) => {
          const before = byKey.get(entry.entryKey);
          const unchanged =
            before !== undefined &&
            !before.withdrawn &&
            before.fromName === entry.fromProviderClubName &&
            before.toName === entry.toProviderClubName;

          return {
            entry,
            outcome: !before ? 'imported' : unchanged ? 'unchanged' : 'updated',
          };
        }),
        withdrawn: missing.length,
        keptDespiteEmptyListing: 0,
      };
    });
  }

  /** The current image only: it is presentation, not evidence. */
  async saveImage(
    imageType: ImageType,
    providerEntityId: string,
    imageUrl: string,
    { reference, observedAt }: ObservedFrom,
  ): Promise<StoredOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const key = [API_FOOTBALL_PROVIDER, imageType, providerEntityId];

      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`football_provider_images:${key.join(':')}`],
      );

      const [before]: { url: string }[] = await manager.query(
        `SELECT image_url AS url FROM football_provider_images
        WHERE provider = $1 AND entity_type = $2 AND provider_entity_id = $3`,
        key,
      );

      await manager.query(
        `INSERT INTO football_provider_images AS stored (
          provider, entity_type, provider_entity_id, image_url, source,
          reference, first_observed_at, last_observed_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
        ON CONFLICT (provider, entity_type, provider_entity_id) DO UPDATE SET
          image_url = EXCLUDED.image_url,
          reference = EXCLUDED.reference,
          last_observed_at = GREATEST(
            stored.last_observed_at, EXCLUDED.last_observed_at
          )`,
        [...key, imageUrl, API_FOOTBALL_SOURCE, reference, observedAt],
      );

      return !before
        ? 'imported'
        : before.url === imageUrl
          ? 'unchanged'
          : 'updated';
    });
  }

  /** Which of the provider's clubs have an approved mapping. */
  async findApprovedClubs(
    providerClubIds: readonly string[],
  ): Promise<Set<string>> {
    const rows: { id: string }[] = await this.dataSource.query(
      `SELECT provider_club_id AS id
      FROM football_club_identity_mappings
      WHERE provider = $1
        AND status = 'approved'
        AND provider_club_id = ANY($2::text[])`,
      [API_FOOTBALL_PROVIDER, [...new Set(providerClubIds)]],
    );

    return new Set(rows.map(({ id }) => id));
  }
}

async function upsertTransfer(
  manager: EntityManager,
  providerPlayerId: string,
  entry: TransferEntry,
  {
    reference,
    observedAt,
    providerUpdatedAt,
  }: ObservedFrom & { providerUpdatedAt: Date | null },
): Promise<void> {
  await manager.query(
    `INSERT INTO football_player_transfer_evidence AS stored (
      provider, provider_player_id, entry_key, provider_date, transfer_date,
      provider_type, transfer_type,
      from_provider_club_id, from_provider_club_name,
      to_provider_club_id, to_provider_club_name,
      provider_updated_at, source, reference,
      first_observed_at, last_observed_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)
    ON CONFLICT (provider, provider_player_id, entry_key) DO UPDATE SET
      from_provider_club_name = EXCLUDED.from_provider_club_name,
      to_provider_club_name = EXCLUDED.to_provider_club_name,
      provider_updated_at = EXCLUDED.provider_updated_at,
      reference = EXCLUDED.reference,
      last_observed_at = GREATEST(
        stored.last_observed_at, EXCLUDED.last_observed_at
      ),
      withdrawn_at = NULL`,
    [
      API_FOOTBALL_PROVIDER,
      providerPlayerId,
      entry.entryKey,
      entry.providerDate,
      entry.transferDate,
      entry.providerType,
      entry.transferType,
      entry.fromProviderClubId,
      entry.fromProviderClubName,
      entry.toProviderClubId,
      entry.toProviderClubName,
      providerUpdatedAt,
      API_FOOTBALL_SOURCE,
      reference,
      observedAt,
    ],
  );
}

async function lockPlayer(
  manager: EntityManager,
  providerPlayerId: string,
): Promise<void> {
  await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `football_player_evidence:${API_FOOTBALL_PROVIDER}:${providerPlayerId}`,
  ]);
}
