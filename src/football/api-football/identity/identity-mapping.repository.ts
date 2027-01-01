import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { API_FOOTBALL_PROVIDER } from '../api-football.types.js';
import {
  IdentityMappingError,
  MAPPING_STATUSES,
  type CanonicalClub,
  type CanonicalPlayer,
  type IdentityMapping,
  type MappedEntity,
  type MappingCandidate,
  type MappingReview,
  type MappingStatus,
} from './identity-mapping.types.js';
import {
  approvalProblem,
  assessSelections,
  countMapped,
  reviewEntries,
  type BatchApproval,
  type ClubMappingReview,
  type SelectionFile,
} from './mapping-review.rules.js';

/** Fixed identifiers only: nothing from outside is put into SQL text. */
const TABLES = {
  player: {
    mappings: 'football_player_identity_mappings',
    provider: 'provider_player_id',
    canonical: 'player_id',
    catalogue: 'football_players',
  },
  club: {
    mappings: 'football_club_identity_mappings',
    provider: 'provider_club_id',
    canonical: 'club_id',
    catalogue: 'football_clubs',
  },
} as const;

/** Stores identity mappings, and reads the canonical side of them. */
@Injectable()
export class IdentityMappingRepository {
  constructor(
    @Inject(DataSource)
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Records candidates for a person to review, never as approved. A pair
   * that was already approved or rejected is left as it is. A candidate that
   * is not the only one for its player or club, on either side, is ambiguous.
   * Returns the open candidates of the canonical ids concerned.
   */
  async saveCandidates(
    entity: MappedEntity,
    candidates: readonly MappingCandidate[],
  ): Promise<IdentityMapping[]> {
    if (candidates.length === 0) {
      return [];
    }

    const { mappings, provider, canonical } = TABLES[entity];
    const canonicalIds = [
      ...new Set(candidates.map(({ canonicalId }) => canonicalId)),
    ];

    return this.dataSource.transaction(async (manager) => {
      await lock(manager, entity);

      for (const candidate of candidates) {
        await manager.query(
          `INSERT INTO ${mappings} AS stored (
            provider, ${provider}, ${canonical}, provider_name, status, match_evidence
          )
          VALUES ($1, $2, $3, $4, $5, $6::jsonb)
          ON CONFLICT (provider, ${provider}, ${canonical}) DO UPDATE SET
            provider_name = EXCLUDED.provider_name,
            status = EXCLUDED.status,
            match_evidence = EXCLUDED.match_evidence,
            updated_at = NOW()
          WHERE stored.status IN ('suggested', 'ambiguous')`,
          [
            API_FOOTBALL_PROVIDER,
            candidate.providerId,
            candidate.canonicalId,
            candidate.providerName,
            candidate.corroborated ? 'suggested' : 'ambiguous',
            JSON.stringify(candidate.evidence),
          ],
        );
      }

      await manager.query(
        `UPDATE ${mappings} open
        SET status = 'ambiguous', updated_at = NOW()
        WHERE open.provider = $1
          AND open.status = 'suggested'
          AND EXISTS (
            SELECT 1
            FROM ${mappings} other
            WHERE other.provider = open.provider
              AND other.status <> 'rejected'
              AND (other.${provider} = open.${provider})
                <> (other.${canonical} = open.${canonical})
          )`,
        [API_FOOTBALL_PROVIDER],
      );

      return find(manager, entity, {
        statuses: ['suggested', 'ambiguous'],
        canonicalIds,
      });
    });
  }

  async list(
    entity: MappedEntity,
    statuses: readonly MappingStatus[],
    canonicalIds?: readonly string[],
  ): Promise<IdentityMapping[]> {
    return find(this.dataSource.manager, entity, { statuses, canonicalIds });
  }

  /**
   * Approves one pair on somebody's authority. A pair that was not suggested
   * with corroborating evidence needs a note saying what it rests on.
   */
  async approve(review: MappingReview): Promise<IdentityMapping> {
    const { entity, canonicalId, note } = review;

    return this.dataSource.transaction(async (manager) => {
      await lockForDecision(manager, entity);
      await assertReviewLog(manager);
      await this.assertCanonical(manager, entity, canonicalId);

      const stored = await find(manager, entity, {
        statuses: MAPPING_STATUSES,
      });
      const current = findPair(stored, review);

      // Repeating it must not replace who approved it, or when.
      if (current?.status === 'approved') {
        return current;
      }

      const clubs = await find(manager, 'club', { statuses: ['approved'] });
      const problem = approvalProblem(entity, review, note, stored, clubs);

      if (problem) {
        throw new IdentityMappingError(problem);
      }

      return this.review(manager, review, 'approved', {
        previousStatus: current?.status ?? null,
        batchId: null,
      });
    });
  }

  /** The open player mappings of a club, for a person to review. */
  async reviewClub(clubId: string): Promise<ClubMappingReview> {
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await manager.query('SET TRANSACTION READ ONLY');
      await this.assertCanonical(manager, 'club', clubId);

      const clubMappings = await find(manager, 'club', {
        statuses: MAPPING_STATUSES,
        canonicalIds: [clubId],
      });
      const [{ name, catalogued }]: { name: string; catalogued: number }[] =
        await manager.query(
          `SELECT name, (SELECT COUNT(*)::int FROM football_players) AS catalogued
          FROM football_clubs WHERE club_id = $1`,
          [clubId],
        );
      const stored = await find(manager, 'player', {
        statuses: MAPPING_STATUSES,
      });
      const players = await findPlayers(manager, clubPlayers(clubId));

      return {
        club: { clubId, name, mappings: clubMappings },
        totals: {
          club: countMapped(
            players.map(({ playerId }) => playerId),
            stored,
          ),
          allPlayers: countMapped(null, stored, catalogued),
        },
        mappings: reviewEntries(
          players,
          stored,
          await find(manager, 'club', { statuses: ['approved'] }),
        ),
      };
    });
  }

  /**
   * Approves the player mappings somebody selected from a review, by the
   * rules of approve: all of them, or none if one is refused. Those that are
   * approved already are left as they are, so it can be repeated. A dry run
   * judges the same, in a transaction that cannot write.
   */
  async approveSelections(
    { clubId, selections }: SelectionFile,
    { reviewedBy, dryRun }: { reviewedBy: string; dryRun: boolean },
  ): Promise<BatchApproval> {
    return this.dataSource.transaction(async (manager) => {
      if (dryRun) {
        await manager.query('SET TRANSACTION READ ONLY');
      }

      await lockForDecision(manager, 'player');
      await assertReviewLog(manager);
      await this.assertCanonical(manager, 'club', clubId);

      const stored = await find(manager, 'player', {
        statuses: MAPPING_STATUSES,
      });
      const results = assessSelections(
        selections,
        await findPlayers(manager, clubPlayers(clubId)),
        stored,
        await find(manager, 'club', { statuses: ['approved'] }),
      );
      const refused = results.some(({ outcome }) => outcome === 'refused');
      const valid = selections.filter(
        (_, index) => results[index].outcome === 'valid',
      );
      const batchId =
        dryRun || refused || valid.length === 0 ? null : randomUUID();

      for (const { playerId, providerId, note } of batchId ? valid : []) {
        const pair = { canonicalId: playerId, providerId };

        await this.review(
          manager,
          { entity: 'player', ...pair, reviewedBy, note },
          'approved',
          { previousStatus: findPair(stored, pair)?.status ?? null, batchId },
        );
      }

      return {
        dryRun,
        clubId,
        reviewedBy,
        accepted: !refused,
        batchId,
        approved: batchId ? valid.length : 0,
        results,
      };
    });
  }

  /** Rules one pair out, or revokes its approval. */
  async reject(review: MappingReview): Promise<IdentityMapping> {
    return this.dataSource.transaction(async (manager) => {
      await lock(manager, review.entity);
      await assertReviewLog(manager);
      await this.assertCanonical(manager, review.entity, review.canonicalId);

      const current = findPair(
        await find(manager, review.entity, {
          statuses: MAPPING_STATUSES,
          canonicalIds: [review.canonicalId],
        }),
        review,
      );

      if (current?.status === 'rejected') {
        return current;
      }

      return this.review(manager, review, 'rejected', {
        previousStatus: current?.status ?? null,
        batchId: null,
      });
    });
  }

  private async review(
    manager: EntityManager,
    { entity, canonicalId, providerId, reviewedBy, note }: MappingReview,
    status: 'approved' | 'rejected',
    log: { previousStatus: MappingStatus | null; batchId: string | null },
  ): Promise<IdentityMapping> {
    const { mappings, provider, canonical } = TABLES[entity];

    await manager.query(
      `INSERT INTO ${mappings} (
        provider, ${provider}, ${canonical}, status,
        reviewed_by, reviewed_at, review_note
      )
      VALUES ($1, $2, $3, $4, $5, NOW(), $6)
      ON CONFLICT (provider, ${provider}, ${canonical}) DO UPDATE SET
        status = EXCLUDED.status,
        reviewed_by = EXCLUDED.reviewed_by,
        reviewed_at = EXCLUDED.reviewed_at,
        review_note = EXCLUDED.review_note,
        updated_at = NOW()`,
      [
        API_FOOTBALL_PROVIDER,
        providerId,
        canonicalId,
        status,
        reviewedBy,
        note,
      ],
    );

    await manager.query(
      `INSERT INTO football_identity_mapping_reviews (
        provider, entity_type, provider_entity_id, canonical_id, decision,
        previous_status, reviewed_by, reviewed_at, review_note,
        match_evidence, batch_id
      )
      SELECT provider, $4, ${provider}, ${canonical}, status,
        $5, reviewed_by, reviewed_at, review_note, match_evidence, $6
      FROM ${mappings}
      WHERE provider = $1 AND ${provider} = $2 AND ${canonical} = $3`,
      [
        API_FOOTBALL_PROVIDER,
        providerId,
        canonicalId,
        entity,
        log.previousStatus,
        log.batchId,
      ],
    );

    const found = await find(manager, entity, {
      statuses: [status],
      canonicalIds: [canonicalId],
    });

    return found.find((mapping) => mapping.providerId === providerId)!;
  }

  private async assertCanonical(
    manager: EntityManager,
    entity: MappedEntity,
    canonicalId: string,
  ): Promise<void> {
    const { catalogue, canonical } = TABLES[entity];
    const rows: unknown[] = await manager.query(
      `SELECT 1 FROM ${catalogue} WHERE ${canonical} = $1`,
      [canonicalId],
    );

    if (rows.length === 0) {
      throw new IdentityMappingError(
        `No ${entity} ${canonicalId} is stored; use the application's own id`,
      );
    }
  }

  // --- Canonical side --------------------------------------------------------

  /** Clubs without an approved mapping: those listed, or the first by name. */
  async findUnmappedClubs(
    clubIds: readonly string[] | null,
    limit: number,
  ): Promise<CanonicalClub[]> {
    return this.dataSource.query(
      `SELECT
        c.club_id AS "clubId",
        c.name,
        ARRAY(
          SELECT DISTINCT l.country
          FROM football_matches m
          JOIN football_leagues l ON l.league_id = m.league_id
          WHERE c.club_id IN (m.home_club_id, m.away_club_id)
            AND l.country IS NOT NULL
          ORDER BY l.country
        ) AS countries
      FROM football_clubs c
      WHERE ($2::text[] IS NULL OR c.club_id = ANY($2))
        AND NOT EXISTS (
          SELECT 1
          FROM football_club_identity_mappings m
          WHERE m.provider = $1
            AND m.club_id = c.club_id
            AND m.status = 'approved'
        )
      ORDER BY c.name, c.club_id
      LIMIT $3`,
      [API_FOOTBALL_PROVIDER, clubIds, limit],
    );
  }

  /**
   * Players without an approved mapping, or with `includeApproved` all of
   * them, with the club and shirt number of their latest ingested lineup.
   * Selected by that club, or by player.
   */
  async findUnmappedPlayers(filter: PlayerFilter): Promise<CanonicalPlayer[]> {
    return findPlayers(this.dataSource.manager, filter);
  }
}

interface PlayerFilter {
  clubIds: readonly string[] | null;
  playerIds: readonly string[] | null;
  includeApproved?: boolean;
}

const clubPlayers = (clubId: string): PlayerFilter => ({
  clubIds: [clubId],
  playerIds: null,
  includeApproved: true,
});

async function findPlayers(
  manager: EntityManager,
  filter: PlayerFilter,
): Promise<CanonicalPlayer[]> {
  return manager.query(
    `SELECT
      latest.player_id AS "playerId",
      p.name,
      latest.club_id AS "clubId",
      c.name AS "clubName",
      latest.shirt_number AS "shirtNumber"
    FROM (
      SELECT DISTINCT ON (l.player_id)
        l.player_id, l.club_id, l.shirt_number
      FROM football_lineups l
      JOIN football_matches m ON m.match_id = l.match_id
      WHERE $3::text[] IS NULL OR l.player_id = ANY($3)
      ORDER BY l.player_id, m.kickoff_at DESC, m.match_id DESC
    ) latest
    JOIN football_players p ON p.player_id = latest.player_id
    JOIN football_clubs c ON c.club_id = latest.club_id
    WHERE ($2::text[] IS NULL OR latest.club_id = ANY($2))
      AND ($4::boolean OR NOT EXISTS (
        SELECT 1
        FROM football_player_identity_mappings mapped
        WHERE mapped.provider = $1
          AND mapped.player_id = latest.player_id
          AND mapped.status = 'approved'
      ))
    ORDER BY c.name, latest.club_id, p.name, latest.player_id`,
    [
      API_FOOTBALL_PROVIDER,
      filter.clubIds,
      filter.playerIds,
      filter.includeApproved ?? false,
    ],
  );
}

function findPair(
  stored: readonly IdentityMapping[],
  pair: Pick<IdentityMapping, 'canonicalId' | 'providerId'>,
): IdentityMapping | undefined {
  return stored.find(
    ({ canonicalId, providerId }) =>
      canonicalId === pair.canonicalId && providerId === pair.providerId,
  );
}

/** A database from before the log would fail on it with a bare SQL error. */
async function assertReviewLog(manager: EntityManager): Promise<void> {
  const [{ present }]: { present: boolean }[] = await manager.query(
    `SELECT to_regclass('football_identity_mapping_reviews') IS NOT NULL AS present`,
  );

  if (!present) {
    throw new IdentityMappingError(
      'decisions cannot be logged: apply db/init/14-identity-mapping-reviews.sql first',
    );
  }
}

/** One writer at a time per kind, so ambiguity is judged on settled rows. */
async function lock(
  manager: EntityManager,
  entity: MappedEntity,
): Promise<void> {
  await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `${TABLES[entity].mappings}:${API_FOOTBALL_PROVIDER}`,
  ]);
}

/**
 * A decision on a player rests on club mappings too, so none may be revoked
 * meanwhile. Always the club first, so that two decisions cannot deadlock.
 */
async function lockForDecision(
  manager: EntityManager,
  entity: MappedEntity,
): Promise<void> {
  await lock(manager, 'club');

  if (entity === 'player') {
    await lock(manager, 'player');
  }
}

async function find(
  manager: EntityManager,
  entity: MappedEntity,
  {
    statuses,
    canonicalIds,
  }: {
    statuses: readonly MappingStatus[];
    canonicalIds?: readonly string[];
  },
): Promise<IdentityMapping[]> {
  const { mappings, provider, canonical, catalogue } = TABLES[entity];

  return manager.query(
    `SELECT
      m.${canonical} AS "canonicalId",
      c.name AS "canonicalName",
      m.${provider} AS "providerId",
      m.provider_name AS "providerName",
      m.status,
      m.match_evidence AS evidence,
      m.reviewed_by AS "reviewedBy",
      m.reviewed_at AS "reviewedAt",
      m.review_note AS "reviewNote",
      m.updated_at AS "updatedAt"
    FROM ${mappings} m
    JOIN ${catalogue} c ON c.${canonical} = m.${canonical}
    WHERE m.provider = $1
      AND m.status = ANY($2::text[])
      AND ($3::text[] IS NULL OR m.${canonical} = ANY($3))
    ORDER BY c.name, m.${canonical}, m.${provider}`,
    [API_FOOTBALL_PROVIDER, statuses, canonicalIds ?? null],
  );
}
