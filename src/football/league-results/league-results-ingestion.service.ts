import { Injectable, Logger } from '@nestjs/common';
import type { FootballLeague } from '../football-data.types.js';
import { PitchApiClient } from '../providers/pitch-api.client.js';
import { LeagueResultsRepository } from './league-results.repository.js';
import { buildLeagueResultsSnapshot } from './league-results.selection.js';
import type {
    LeagueResultsListingCoverage,
    LeagueResultsSaveOutcome,
} from './league-results.types.js';

export interface LeagueResultsIngestionRequest {
    /** Verified league metadata; the name and country are stored as given. */
    league: FootballLeague;
    season: string;
}

export interface LeagueResultsIngestionSummary {
    leagueId: string;
    season: string;
    fetchedAt: Date;
    listing: LeagueResultsListingCoverage;
    /** Results in the fetched listing. */
    results: number;
    outcome: LeagueResultsSaveOutcome;
    durationMs: number;
}

/**
 * Ingests the results of one league season from a single PitchAPI
 * played-matches request and stores them as one snapshot. Independent of the
 * detailed match ingestion: it makes no per-match requests and writes only
 * the league results tables. Running it again with unchanged provider data
 * changes no stored result.
 */
@Injectable()
export class LeagueResultsIngestionService {
    private readonly logger = new Logger(LeagueResultsIngestionService.name);

    constructor(
        private readonly client: PitchApiClient,
        private readonly repository: LeagueResultsRepository,
    ) {}

    async ingest(
        request: LeagueResultsIngestionRequest,
    ): Promise<LeagueResultsIngestionSummary> {
        validateRequest(request);

        const startedAt = performance.now();
        const { league, season } = request;

        this.logger.log(
            `Fetching played matches for league ${league.leagueId} (${league.name}), season ${season}`,
        );

        const matches = await this.client.getPlayedMatches(
            league.leagueId,
            season,
        );
        const fetchedAt = new Date();
        const snapshot = buildLeagueResultsSnapshot(
            league,
            season,
            matches,
            fetchedAt,
        );
        const { listing } = snapshot;

        this.logger.log(
            `Provider listed ${listing.providerMatches} matches: ${snapshot.results.length} results, ` +
                `${listing.duplicateMatches} duplicates, ${listing.excludedNotFinished} not finished, ` +
                `${listing.excludedMissingScore} without a score, ` +
                `${listing.excludedInvalidKickoff} without a valid kickoff`,
        );

        const outcome = await this.repository.saveSnapshot(snapshot);

        if (outcome.status === 'stale') {
            this.logger.warn(
                `A snapshot fetched at ${outcome.storedFetchedAt.toISOString()} is already stored; nothing was written`,
            );
        } else {
            this.logger.log(
                `Stored results: ${outcome.inserted} added, ${outcome.updated} updated, ` +
                    `${outcome.unchanged} unchanged, ${outcome.removed} removed`,
            );
        }

        return {
            leagueId: league.leagueId,
            season,
            fetchedAt,
            listing,
            results: snapshot.results.length,
            outcome,
            durationMs: Math.round(performance.now() - startedAt),
        };
    }
}

function validateRequest({ league, season }: LeagueResultsIngestionRequest): void {
    if (league.leagueId.trim().length === 0) {
        throw new Error('League id must be a non-empty string');
    }

    if (league.name.trim().length === 0) {
        throw new Error('League name must be a non-empty string');
    }

    if (season.trim().length === 0) {
        throw new Error('Season must be a non-empty string');
    }
}
