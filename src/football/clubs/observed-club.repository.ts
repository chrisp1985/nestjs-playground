import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { FootballClub } from '../football-data.types.js';

/**
 * Clubs that played at least one ingested match in a league and season, home
 * or away. Ordered by name, then id, so the order is stable for a selector.
 *
 * Both values are bind parameters; the two branches use
 * idx_football_matches_league_season.
 */
export const OBSERVED_CLUBS_SQL = `
WITH observed AS (
    SELECT home_club_id AS club_id
    FROM football_matches
    WHERE league_id = $1 AND season = $2
    UNION
    SELECT away_club_id AS club_id
    FROM football_matches
    WHERE league_id = $1 AND season = $2
)
SELECT
    c.club_id AS "clubId",
    c.name,
    c.image_url AS "imageUrl"
FROM observed o
JOIN football_clubs c ON c.club_id = o.club_id
ORDER BY c.name, c.club_id`;

/** Which of the ids are in the local club catalogue, whatever the season. */
export const KNOWN_CLUB_IDS_SQL = `
SELECT club_id AS "clubId"
FROM football_clubs
WHERE club_id = ANY($1::text[])`;

/** Reads the local database only; never PitchAPI. */
@Injectable()
export class ObservedClubRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findByLeagueAndSeason(
    leagueId: string,
    season: string,
  ): Promise<FootballClub[]> {
    const rows: FootballClub[] = await this.dataSource.query(
      OBSERVED_CLUBS_SQL,
      [leagueId, season],
    );

    return rows.map(({ clubId, name, imageUrl }) => ({
      clubId,
      name,
      imageUrl,
    }));
  }

  async findKnownIds(clubIds: readonly string[]): Promise<string[]> {
    const rows: { clubId: string }[] = await this.dataSource.query(
      KNOWN_CLUB_IDS_SQL,
      [[...clubIds]],
    );

    return rows.map(({ clubId }) => clubId);
  }
}
