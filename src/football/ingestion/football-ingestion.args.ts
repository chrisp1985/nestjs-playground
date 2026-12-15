import { parseArgs } from 'node:util';
import type { FootballLeague } from '../football-data.types.js';

export const FOOTBALL_INGESTION_USAGE = `Usage:
  node dist/football/ingestion/football-ingestion.cli.js \\
    --league <provider league id> --season <season> --limit <n> \\
    (--league-name <name> [--league-country <country>] | --league-catalogue <file.json>) \\
    [--refresh]

Options:
  --league            PitchAPI league id, e.g. l_4WFCIZ
  --league-name       Verified league name to store
  --league-country    Verified league country to store (optional)
  --league-catalogue  JSON file of verified leagues:
                      [{ "leagueId": "...", "name": "...", "country": "..." | null }]
  --season            Season as PitchAPI expects it, e.g. 2026/2027
  --limit             Maximum number of matches to ingest (required)
  --refresh           Re-ingest matches that are already stored
  --help              Show this message`;

export class FootballIngestionArgsError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'FootballIngestionArgsError';
    }
}

export interface FootballIngestionArgs {
    leagueId: string;
    /** From --league-name / --league-country, when no catalogue is used. */
    explicitLeague: FootballLeague | null;
    leagueCataloguePath: string | null;
    season: string;
    limit: number;
    refresh: boolean;
}

export type ParsedFootballIngestionArgs =
    | { help: true }
    | ({ help: false } & FootballIngestionArgs);

export function parseFootballIngestionArgs(
    argv: string[],
): ParsedFootballIngestionArgs {
    let values;

    try {
        ({ values } = parseArgs({
            args: argv,
            strict: true,
            allowPositionals: false,
            options: {
                league: { type: 'string' },
                'league-name': { type: 'string' },
                'league-country': { type: 'string' },
                'league-catalogue': { type: 'string' },
                season: { type: 'string' },
                limit: { type: 'string' },
                refresh: { type: 'boolean', default: false },
                help: { type: 'boolean', default: false },
            },
        }));
    } catch (error) {
        throw new FootballIngestionArgsError(
            error instanceof Error ? error.message : String(error),
        );
    }

    if (values.help) {
        return { help: true };
    }

    const leagueId = requireValue(values.league, '--league');
    const season = requireValue(values.season, '--season');
    const limit = parseLimit(requireValue(values.limit, '--limit'));
    const name = optionalValue(values['league-name'], '--league-name');
    const country = optionalValue(
        values['league-country'],
        '--league-country',
    );
    const cataloguePath = optionalValue(
        values['league-catalogue'],
        '--league-catalogue',
    );

    if (cataloguePath !== null && (name !== null || country !== null)) {
        throw new FootballIngestionArgsError(
            'Use either --league-catalogue or --league-name/--league-country, not both',
        );
    }

    if (cataloguePath === null && name === null) {
        throw new FootballIngestionArgsError(
            'League metadata is required: pass --league-name (and optionally --league-country) or --league-catalogue',
        );
    }

    return {
        help: false,
        leagueId,
        explicitLeague:
            name === null ? null : { leagueId, name, country },
        leagueCataloguePath: cataloguePath,
        season,
        limit,
        refresh: values.refresh,
    };
}

/**
 * Finds a league in a catalogue file's parsed contents. Every entry is
 * validated, so a malformed catalogue is rejected even when the requested
 * league is well formed.
 */
export function findLeagueInCatalogue(
    catalogue: unknown,
    leagueId: string,
): FootballLeague {
    if (!Array.isArray(catalogue)) {
        throw new FootballIngestionArgsError(
            'League catalogue must be a JSON array',
        );
    }

    const leagues = catalogue.map((entry: unknown, index) =>
        parseCatalogueEntry(entry, index),
    );
    const matches = leagues.filter((league) => league.leagueId === leagueId);

    if (matches.length === 0) {
        throw new FootballIngestionArgsError(
            `League ${leagueId} is not in the league catalogue`,
        );
    }

    if (matches.length > 1) {
        throw new FootballIngestionArgsError(
            `League ${leagueId} appears more than once in the league catalogue`,
        );
    }

    return matches[0];
}

function parseCatalogueEntry(entry: unknown, index: number): FootballLeague {
    const fail = (reason: string): never => {
        throw new FootballIngestionArgsError(
            `League catalogue entry ${index} ${reason}`,
        );
    };

    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return fail('must be an object');
    }

    const { leagueId, name, country } = entry as Record<string, unknown>;

    if (typeof leagueId !== 'string' || leagueId.trim().length === 0) {
        fail('must have a non-empty leagueId');
    }

    if (typeof name !== 'string' || name.trim().length === 0) {
        fail('must have a non-empty name');
    }

    if (
        country !== undefined &&
        country !== null &&
        (typeof country !== 'string' || country.trim().length === 0)
    ) {
        fail('must have a non-empty country, null or no country');
    }

    return {
        leagueId: leagueId as string,
        name: (name as string).trim(),
        country: typeof country === 'string' ? country.trim() : null,
    };
}

function requireValue(value: string | undefined, flag: string): string {
    const trimmed = value?.trim();

    if (!trimmed) {
        throw new FootballIngestionArgsError(`${flag} is required`);
    }

    return trimmed;
}

function optionalValue(value: string | undefined, flag: string): string | null {
    if (value === undefined) {
        return null;
    }

    return requireValue(value, flag);
}

function parseLimit(value: string): number {
    if (!/^\d+$/.test(value) || Number(value) < 1) {
        throw new FootballIngestionArgsError(
            '--limit must be a positive integer',
        );
    }

    return Number(value);
}
