import { parseArgs } from 'node:util';
import type { FootballLeague } from '../football-data.types.js';
import { FootballIngestionArgsError } from '../ingestion/football-ingestion.args.js';

export const LEAGUE_RESULTS_INGESTION_USAGE = `Usage:
  node dist/football/league-results/league-results-ingestion.cli.js \\
    --league <provider league id> --season <season> \\
    (--league-name <name> [--league-country <country>] | --league-catalogue <file.json>)

Stores the results of every finished match in one league season from a
single PitchAPI request. Safe to re-run: the stored results become those of
the latest listing, and unchanged results are not rewritten.

Options:
  --league            PitchAPI league id, e.g. l_4WFCIZ
  --league-name       Verified league name to store
  --league-country    Verified league country to store (optional)
  --league-catalogue  JSON file of verified leagues:
                      [{ "leagueId": "...", "name": "...", "country": "..." | null }]
  --season            Season as PitchAPI expects it, e.g. 2026/2027
  --help              Show this message`;

export interface LeagueResultsIngestionArgs {
    leagueId: string;
    /** From --league-name / --league-country, when no catalogue is used. */
    explicitLeague: FootballLeague | null;
    leagueCataloguePath: string | null;
    season: string;
}

export type ParsedLeagueResultsIngestionArgs =
    | { help: true }
    | ({ help: false } & LeagueResultsIngestionArgs);

/** Throws FootballIngestionArgsError for invalid arguments. */
export function parseLeagueResultsIngestionArgs(
    argv: string[],
): ParsedLeagueResultsIngestionArgs {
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
    const name = optionalValue(values['league-name'], '--league-name');
    const country = optionalValue(values['league-country'], '--league-country');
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
        explicitLeague: name === null ? null : { leagueId, name, country },
        leagueCataloguePath: cataloguePath,
        season,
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
    return value === undefined ? null : requireValue(value, flag);
}
