import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PitchApiMatch } from './pitch-api.types.js';
import {
    parsePitchApiEnvelope,
    parsePlayedMatchesResponse,
    PitchApiValidationError,
} from './pitch-api.validation.js';

type PitchApiDataParser<T> = (data: unknown, endpoint: string) => T;

const passThroughData: PitchApiDataParser<unknown> = (data) => data;

@Injectable()
export class PitchApiClient {
    private readonly baseUrl: string;
    private readonly apiKey: string;

    constructor(
        @Inject(ConfigService)
        configService: ConfigService,
    ) {
        this.baseUrl = configService
            .getOrThrow<string>('PITCH_API_BASE_URL')
            .replace(/\/+$/, '');

        this.apiKey = configService
            .getOrThrow<string>('PITCH_API_KEY');
    }

    async getPlayedMatches(
        leagueId: string,
        season: string,
    ): Promise<PitchApiMatch[]> {
        const params = new URLSearchParams({
            season,
            status: 'played',
        });

        const response = await this.get(
            `/leagues/${encodeURIComponent(leagueId)}/matches?${params}`,
            parsePlayedMatchesResponse,
        );

        return response.matches;
    }

    async getMatchLineups(matchId: string): Promise<unknown> {
        return this.get(
            `/matches/${encodeURIComponent(matchId)}/lineups`,
            passThroughData,
        );
    }

    async getMatchPlayerStats(matchId: string): Promise<unknown> {
        return this.get(
            `/matches/${encodeURIComponent(matchId)}/players`,
            passThroughData,
        );
    }

    async getMatchAdvancedStats(matchId: string): Promise<unknown> {
        return this.get(
            `/matches/${encodeURIComponent(matchId)}/advanced`,
            passThroughData,
        );
    }

    async getMatchAdvancedPlayerStats(
        matchId: string,
    ): Promise<unknown> {
        return this.get(
            `/matches/${encodeURIComponent(matchId)}/advanced/players`,
            passThroughData,
        );
    }

    private async get<T>(
        path: string,
        parseData: PitchApiDataParser<T>,
    ): Promise<T> {
        const response = await fetch(
            `${this.baseUrl}${path}`,
            {
                headers: {
                    'X-API-KEY': this.apiKey,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(10_000),
            },
        );

        if (!response.ok) {
            throw new Error(
                `PitchAPI request failed: HTTP ${response.status}`,
            );
        }

        let body: unknown;

        try {
            body = await response.json();
        } catch (error) {
            // Abort/timeout and stream errors are not malformed bodies.
            if (!(error instanceof SyntaxError)) {
                throw error;
            }

            throw new PitchApiValidationError(
                path,
                'response body',
                'must be valid JSON',
            );
        }

        return parseData(parsePitchApiEnvelope(body, path), path);
    }
}