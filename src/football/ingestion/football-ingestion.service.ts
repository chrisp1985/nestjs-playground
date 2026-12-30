import { Injectable, Logger } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import type { FootballLeague } from '../football-data.types.js';
import {
    FINISHED_MATCH_STATUS,
    FootballDataMapper,
    type FootballDataQualityIssue,
    type FootballMatchMapping,
    type PitchApiMatchDetails,
} from '../mapping/football-data.mapper.js';
import {
    FootballDatasetMismatchError,
    FootballRepository,
} from '../persistence/football.repository.js';
import {
    PitchApiClient,
    PitchApiHttpError,
} from '../providers/pitch-api.client.js';
import type { PitchApiMatch } from '../providers/pitch-api.types.js';

/** After this many failures in a row the run stops, whatever the cause. */
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

/** Error text kept in a summary is cut to this length. */
const MAX_REASON_LENGTH = 300;

export interface FootballIngestionRequest {
    /** Verified league metadata; the name and country are stored as given. */
    league: FootballLeague;
    season: string;
    /** Maximum number of matches to ingest, applied after skipping. */
    limit: number;
    /** Re-ingest matches that are already stored. Default false. */
    refresh?: boolean;
    maxConsecutiveFailures?: number;
}

export type FootballIngestionStage = 'fetch' | 'map' | 'persist';

export interface FootballIngestionFailure {
    matchId: string;
    stage: FootballIngestionStage;
    reason: string;
}

export interface FootballIngestionSummary {
    leagueId: string;
    season: string;
    refresh: boolean;
    limit: number;
    /** Distinct matches returned by the provider. */
    discovered: number;
    /** Matches that are not finished or have no usable kickoff time. */
    ineligible: number;
    /** Matches already stored, skipped because refresh was not requested. */
    skipped: number;
    /** Matches whose processing started. */
    attempted: number;
    successful: number;
    failed: number;
    failedMatchIds: string[];
    failures: FootballIngestionFailure[];
    /** Provider data left out of matches that were otherwise stored. */
    dataQualityIssues: FootballDataQualityIssue[];
    /** Why the run stopped before processing every selected match, if it did. */
    stoppedEarly: string | null;
    durationMs: number;
}

/** Wraps a match failure with the stage it happened in. */
class MatchIngestionError extends Error {
    constructor(
        readonly stage: FootballIngestionStage,
        cause: unknown,
    ) {
        super(describeError(cause), { cause });
        this.name = 'MatchIngestionError';
    }
}

/**
 * Ingests completed matches for one league and season: discovers them with
 * PitchAPI, fetches the four detail responses per match, maps them and stores
 * each match in its own transaction.
 *
 * Matches are processed one at a time. API calls are made before, and never
 * inside, the database transaction. A failing match is recorded and the run
 * continues, except for failures that would repeat for every match
 * (authentication, rate limiting, an unreachable database), which stop it.
 */
@Injectable()
export class FootballIngestionService {
    private readonly logger = new Logger(FootballIngestionService.name);

    constructor(
        private readonly client: PitchApiClient,
        private readonly mapper: FootballDataMapper,
        private readonly repository: FootballRepository,
    ) {}

    async ingest(
        request: FootballIngestionRequest,
    ): Promise<FootballIngestionSummary> {
        validateRequest(request);

        const startedAt = performance.now();
        const { league, season, limit } = request;
        const refresh = request.refresh ?? false;
        const maxConsecutiveFailures =
            request.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;

        this.logger.log(
            `Discovering completed matches for league ${league.leagueId} (${league.name}), season ${season}`,
        );

        const provided = await this.client.getPlayedMatches(
            league.leagueId,
            season,
        );
        const { matches: candidates, duplicates } = distinctById(provided);
        const eligible = selectEligible(candidates);
        const ineligible = candidates.length - eligible.length;

        if (duplicates > 0) {
            this.logger.warn(
                `Provider returned ${duplicates} duplicate match entries; each match is processed once`,
            );
        }

        if (ineligible > 0) {
            this.logger.warn(
                `${ineligible} matches are not "${FINISHED_MATCH_STATUS}" or have no valid kickoff time and are excluded`,
            );
        }

        const ingested = refresh
            ? new Set<string>()
            : await this.repository.findIngestedMatchIds(
                  league.leagueId,
                  season,
              );
        const pending = eligible.filter((match) => !ingested.has(match.id));
        const skipped = eligible.length - pending.length;
        const selected = pending.slice(0, limit);

        this.logger.log(
            `Discovered ${candidates.length} matches: ${eligible.length} eligible, ` +
                `${skipped} already ingested${refresh ? '' : ' (skipped)'}, ` +
                `${selected.length} selected (limit ${limit}${refresh ? ', refresh' : ''})`,
        );

        const summary: FootballIngestionSummary = {
            leagueId: league.leagueId,
            season,
            refresh,
            limit,
            discovered: candidates.length,
            ineligible,
            skipped,
            attempted: 0,
            successful: 0,
            failed: 0,
            failedMatchIds: [],
            failures: [],
            dataQualityIssues: [],
            stoppedEarly: null,
            durationMs: 0,
        };

        let consecutiveFailures = 0;

        for (const [index, match] of selected.entries()) {
            const position = `[${index + 1}/${selected.length}]`;

            summary.attempted += 1;
            this.logger.log(
                `${position} Ingesting match ${match.id} (${match.time_utc}): ` +
                    `${match.home_team.name} vs ${match.away_team.name}`,
            );

            const matchStartedAt = performance.now();

            try {
                const { dataset, dataQualityIssues } = await this.ingestMatch(
                    league,
                    season,
                    match,
                );

                summary.successful += 1;
                consecutiveFailures = 0;
                this.logger.log(
                    `${position} Stored match ${match.id}: ` +
                        `${dataset.players.length} players, ` +
                        `${dataset.lineups.length} lineup entries, ` +
                        `${dataset.playerStats.length} player statistics ` +
                        `in ${elapsedMs(matchStartedAt)} ms`,
                );

                for (const issue of dataQualityIssues) {
                    summary.dataQualityIssues.push(issue);
                    this.logger.warn(
                        `${position} Match ${match.id}: omitted substitute ${issue.playerId} ` +
                            `(club ${issue.clubId}) from the lineup; the provider sent no name`,
                    );
                }
            } catch (error) {
                const failure = toMatchFailure(match.id, error);

                summary.failed += 1;
                summary.failedMatchIds.push(match.id);
                summary.failures.push(failure);
                consecutiveFailures += 1;
                this.logger.warn(
                    `${position} Match ${match.id} failed during ${failure.stage}: ${failure.reason}`,
                );

                const stopReason =
                    stopReasonFor(error) ??
                    (consecutiveFailures >= maxConsecutiveFailures
                        ? `${consecutiveFailures} consecutive match failures`
                        : null);

                if (stopReason !== null) {
                    summary.stoppedEarly = stopReason;
                    this.logger.error(
                        `Stopping ingestion after match ${match.id}: ${stopReason}. ` +
                            `${selected.length - index - 1} selected matches were not attempted`,
                    );
                    break;
                }
            }
        }

        summary.durationMs = elapsedMs(startedAt);

        this.logger.log(
            `Ingestion finished in ${summary.durationMs} ms: ` +
                `${summary.successful} succeeded, ${summary.failed} failed, ` +
                `${summary.skipped} skipped`,
        );

        return summary;
    }

    private async ingestMatch(
        league: FootballLeague,
        season: string,
        match: PitchApiMatch,
    ): Promise<FootballMatchMapping> {
        const details = await runStage('fetch', () =>
            this.fetchDetails(league.leagueId, season, match),
        );
        const mapping = await runStage('map', () =>
            this.mapper.mapPitchApiMatch(details),
        );

        await runStage('persist', () =>
            this.repository.saveMatch(league, mapping.dataset),
        );

        return mapping;
    }

    /** Sequential, and stops at the first failing request. */
    private async fetchDetails(
        leagueId: string,
        season: string,
        match: PitchApiMatch,
    ): Promise<PitchApiMatchDetails> {
        const lineups = await this.client.getMatchLineups(match.id);
        const playerStats = await this.client.getMatchPlayerStats(match.id);
        const advancedStats = await this.client.getMatchAdvancedStats(
            match.id,
        );
        const advancedPlayerStats =
            await this.client.getMatchAdvancedPlayerStats(match.id);

        return {
            leagueId,
            season,
            match,
            lineups,
            playerStats,
            advancedStats,
            advancedPlayerStats,
        };
    }
}

function validateRequest({
    league,
    season,
    limit,
    maxConsecutiveFailures,
}: FootballIngestionRequest): void {
    if (league.leagueId.trim().length === 0) {
        throw new Error('League id must be a non-empty string');
    }

    if (league.name.trim().length === 0) {
        throw new Error('League name must be a non-empty string');
    }

    if (season.trim().length === 0) {
        throw new Error('Season must be a non-empty string');
    }

    if (!Number.isInteger(limit) || limit < 1) {
        throw new Error('Limit must be a positive integer');
    }

    if (
        maxConsecutiveFailures !== undefined &&
        (!Number.isInteger(maxConsecutiveFailures) ||
            maxConsecutiveFailures < 1)
    ) {
        throw new Error('maxConsecutiveFailures must be a positive integer');
    }
}

function distinctById(matches: PitchApiMatch[]): {
    matches: PitchApiMatch[];
    duplicates: number;
} {
    const byId = new Map<string, PitchApiMatch>();

    for (const match of matches) {
        if (!byId.has(match.id)) {
            byId.set(match.id, match);
        }
    }

    return {
        matches: [...byId.values()],
        duplicates: matches.length - byId.size,
    };
}

/**
 * Finished matches with a parseable kickoff, most recent first. Equal
 * kickoffs are ordered by match id, so the order never depends on the order
 * the provider returned them in.
 */
export function selectEligible(matches: PitchApiMatch[]): PitchApiMatch[] {
    return matches
        .map((match) => ({ match, kickoff: Date.parse(match.time_utc) }))
        .filter(
            ({ match, kickoff }) =>
                match.status === FINISHED_MATCH_STATUS &&
                Number.isFinite(kickoff),
        )
        .sort(
            (a, b) =>
                b.kickoff - a.kickoff ||
                (a.match.id < b.match.id ? -1 : a.match.id > b.match.id ? 1 : 0),
        )
        .map(({ match }) => match);
}

async function runStage<T>(
    stage: FootballIngestionStage,
    work: () => T | Promise<T>,
): Promise<T> {
    try {
        return await work();
    } catch (error) {
        throw new MatchIngestionError(stage, error);
    }
}

function toMatchFailure(
    matchId: string,
    error: unknown,
): FootballIngestionFailure {
    if (error instanceof MatchIngestionError) {
        return { matchId, stage: error.stage, reason: error.message };
    }

    return { matchId, stage: 'fetch', reason: describeError(error) };
}

/**
 * Returns why the run must stop after this failure, or null when the failure
 * is specific to the match.
 */
function stopReasonFor(error: unknown): string | null {
    if (!(error instanceof MatchIngestionError)) {
        return describeError(error);
    }

    const { cause } = error;

    if (cause instanceof PitchApiHttpError) {
        if (cause.isAuthenticationFailure) {
            return `PitchAPI rejected the credentials (HTTP ${cause.status})`;
        }

        if (cause.isRateLimited) {
            return (
                'PitchAPI rate limit reached (HTTP 429' +
                (cause.retryAfterSeconds === null
                    ? ')'
                    : `, retry after ${cause.retryAfterSeconds} s)`)
            );
        }
    }

    // A rejected statement or dataset concerns this match only; anything
    // else from the database (connection or pool failures) would recur.
    if (
        error.stage === 'persist' &&
        !(cause instanceof QueryFailedError) &&
        !(cause instanceof FootballDatasetMismatchError)
    ) {
        return `database failure: ${error.message}`;
    }

    return null;
}

/** Error messages only: never stacks, query parameters or payloads. */
function describeError(error: unknown): string {
    const message =
        error instanceof Error ? `${error.name}: ${error.message}` : String(error);

    return message.length > MAX_REASON_LENGTH
        ? `${message.slice(0, MAX_REASON_LENGTH)}…`
        : message;
}

function elapsedMs(startedAt: number): number {
    return Math.round(performance.now() - startedAt);
}
