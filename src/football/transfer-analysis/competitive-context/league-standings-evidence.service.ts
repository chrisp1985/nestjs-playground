import { Injectable, Logger } from '@nestjs/common';
import {
  ClubCompetitiveContextService,
  type CalculatedLeagueStandings,
} from '../../league-results/club-competitive-context.service.js';

export type LeagueStandingsLookup =
  | { status: 'found'; standings: CalculatedLeagueStandings }
  /** No results are stored, whether or not the league id is a real one. */
  | { status: 'not_stored' }
  | { status: 'failed' };

/** One season's standings by league id. */
export type LeagueStandingsEvidence = ReadonlyMap<
  string,
  LeagueStandingsLookup
>;

/**
 * Reads the standings one analysis needs, before its pure assembly.
 *
 * Each league is read once per call however many clubs or candidates share
 * it, so every comparison within a league also uses the same snapshot.
 * Nothing is kept between calls: a later run sees newly ingested results.
 */
@Injectable()
export class LeagueStandingsEvidenceService {
  private readonly logger = new Logger(LeagueStandingsEvidenceService.name);

  constructor(
    private readonly competitiveContext: ClubCompetitiveContextService,
  ) {}

  /**
   * Never rejects. The context only supplements a finished analysis, so a
   * failed read is logged and reported as such instead of discarding it.
   */
  async gather(
    season: string,
    leagueIds: readonly string[],
  ): Promise<LeagueStandingsEvidence> {
    return new Map(
      await Promise.all(
        [...new Set(leagueIds)].map(
          async (leagueId) =>
            [leagueId, await this.lookUp(season, leagueId)] as const,
        ),
      ),
    );
  }

  private async lookUp(
    season: string,
    leagueId: string,
  ): Promise<LeagueStandingsLookup> {
    try {
      const standings = await this.competitiveContext.getCalculatedStandings({
        leagueId,
        season,
      });

      return standings
        ? { status: 'found', standings }
        : { status: 'not_stored' };
    } catch (error: unknown) {
      this.logger.error(
        `Could not read the standings of league ${leagueId}, season ${season}`,
        error instanceof Error ? error.stack : String(error),
      );

      return { status: 'failed' };
    }
  }
}
