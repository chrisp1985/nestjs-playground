import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
    PitchApiResponse,
    PitchApiMatch,
    PitchApiMatchesResponse,
} from './pitch-api.types.js';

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

        const response =
            await this.get<PitchApiMatchesResponse>(
                `/leagues/${encodeURIComponent(leagueId)}/matches?${params}`,
            );

        return response.matches;
    }

    async getMatchLineups(matchId: string): Promise<unknown> {
        return this.get<unknown>(
            `/matches/${encodeURIComponent(matchId)}/lineups`,
        );
    }

    async getMatchPlayerStats(matchId: string): Promise<unknown> {
        return this.get<unknown>(
            `/matches/${encodeURIComponent(matchId)}/players`,
        );
    }

    async getMatchAdvancedStats(matchId: string): Promise<unknown> {
        return this.get<unknown>(
            `/matches/${encodeURIComponent(matchId)}/advanced`,
        );
    }

    async getMatchAdvancedPlayerStats(
        matchId: string,
    ): Promise<unknown> {
        return this.get<unknown>(
            `/matches/${encodeURIComponent(matchId)}/advanced/players`,
        );
    }    

    private async get<T>(path: string): Promise<T> {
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

        const body =
            (await response.json()) as PitchApiResponse<T>;

        return body.data;
    }
}