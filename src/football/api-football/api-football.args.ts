import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT } from './api-football.limits.js';
import {
  MAPPED_ENTITIES,
  MAPPING_STATUSES,
  type MappedEntity,
  type MappingStatus,
} from './identity/identity-mapping.types.js';

/** Invalid command-line arguments; shown with the usage. */
export class ApiFootballArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiFootballArgsError';
  }
}

export const DEFAULT_PLAYER_LIMIT = 5;
export const DEFAULT_CLUB_LIMIT = 5;
export const DEFAULT_RUN_REQUEST_LIMIT = 20;
export const DEFAULT_MIN_AGE_HOURS = 24;
const MAX_LIMIT = 1_000;

// --- Ingestion ---------------------------------------------------------------

export const INGESTION_USAGE = `Usage:
  npm run ingest:api-football -- [options]

Ingests dates of birth, transfer histories, player photos and club badges from
API-Football for players with an approved identity mapping. Safe to re-run.

Options:
  --dry-run            Show who would be ingested and the requests it takes.
                       Sends no request and writes nothing
  --player <id>        Application player id; repeatable. Without it, the
                       approved players ingested longest ago
  --limit <n>          Most players to ingest (default ${DEFAULT_PLAYER_LIMIT})
  --max-requests <n>   Most requests to send, retries included (default ${DEFAULT_RUN_REQUEST_LIMIT}).
                       The daily budget applies as well
  --min-age-hours <n>  Skip players ingested more recently (default ${DEFAULT_MIN_AGE_HOURS}; 0 for none)
  --help               Show this message`;

export interface IngestionArgs {
  dryRun: boolean;
  playerIds: string[] | null;
  limit: number;
  maxRequests: number;
  minAgeHours: number;
}

/** Null for --help. */
export function parseIngestionArgs(argv: string[]): IngestionArgs | null {
  const { values } = parse(argv, {
    'dry-run': { type: 'boolean' },
    player: { type: 'string', multiple: true },
    limit: { type: 'string' },
    'max-requests': { type: 'string' },
    'min-age-hours': { type: 'string' },
    help: { type: 'boolean' },
  });

  if (values.help) {
    return null;
  }

  return {
    dryRun: values['dry-run'] === true,
    playerIds: ids(values.player, '--player'),
    limit: integer(values.limit, '--limit', 1, MAX_LIMIT, DEFAULT_PLAYER_LIMIT),
    maxRequests: runRequests(values['max-requests']),
    minAgeHours: integer(
      values['min-age-hours'],
      '--min-age-hours',
      0,
      24 * 365,
      DEFAULT_MIN_AGE_HOURS,
    ),
  };
}

// --- Diagnostic --------------------------------------------------------------

/** One page of transfers and the most pages of players, without a retry. */
export const DEFAULT_DIAGNOSTIC_REQUEST_LIMIT = 6;
export const MAX_DIAGNOSTIC_REQUEST_LIMIT = 10;

/** For the player profiles of one team and season. */
export const MAX_PROFILES_REQUEST_LIMIT = 3;

export const DIAGNOSTIC_USAGE = `Usage:
  npm run inspect:api-football -- --club <id> --season <year> [options]
  npm run inspect:api-football -- --club <id> --squad [--dry-run]
  npm run inspect:api-football -- --club <id> --season <year> --profiles [options]

Reads the transfers and the players API-Football lists for one club with an
approved identity mapping, and prints a summary. With --squad, reads its current
squad instead, and compares it with the stored one. With --profiles, reads only
the players of the season, and compares them with the approved mappings. Stores no evidence and changes
no mapping. Requests are recorded in the request ledger, as always.

Options:
  --club <id>          Application club id, e.g. t_2g37DO
  --season <year>      The year the season starts in, e.g. 2025
  --squad              The current squad only. Sends one request and never
                       retries it; takes none of the options below but --dry-run
  --profiles           The players of the season only, page by page. Keeps the
                       pages read if the requests run out
  --max-requests <n>   Most requests to send, retries included (default ${DEFAULT_DIAGNOSTIC_REQUEST_LIMIT},
                       at most ${MAX_DIAGNOSTIC_REQUEST_LIMIT}; with --profiles, default and most ${MAX_PROFILES_REQUEST_LIMIT}). The daily budget applies as well
  --provider-player <n>  Also show everything listed for this API-Football player
  --dry-run            Check the mapping and the daily budget. Sends no request
  --help               Show this message`;

export type DiagnosticArgs =
  | {
      mode: 'listings';
      clubId: string;
      season: number;
      /** Shown in full, if listed. */
      providerPlayerId: number | null;
      maxRequests: number;
      dryRun: boolean;
    }
  | {
      mode: 'profiles';
      clubId: string;
      season: number;
      maxRequests: number;
      dryRun: boolean;
    }
  | { mode: 'squad'; clubId: string; maxRequests: 1; dryRun: boolean };

/** Null for --help. */
export function parseDiagnosticArgs(argv: string[]): DiagnosticArgs | null {
  const { values } = parse(argv, {
    ...REQUEST_OPTIONS,
    // Repeatable only so that a second club is refused, not ignored.
    club: { type: 'string', multiple: true },
    season: { type: 'string' },
    'provider-player': { type: 'string' },
    squad: { type: 'boolean' },
    profiles: { type: 'boolean' },
  });

  if (values.help) {
    return null;
  }

  const clubIds = ids(values.club, '--club') ?? [];

  if (clubIds.length !== 1) {
    throw new ApiFootballArgsError('exactly one --club is required');
  }

  const dryRun = values['dry-run'] === true;

  if (values.squad) {
    const unused = (
      ['season', 'provider-player', 'max-requests', 'profiles'] as const
    ).find((option) => values[option] !== undefined);

    if (unused) {
      throw new ApiFootballArgsError(`--${unused} does not go with --squad`);
    }

    return { mode: 'squad', clubId: clubIds[0], maxRequests: 1, dryRun };
  }

  const season = integer(
    required(values.season, '--season'),
    '--season',
    1900,
    2100,
    0,
  );

  if (values.profiles) {
    if (values['provider-player'] !== undefined) {
      throw new ApiFootballArgsError(
        '--provider-player does not go with --profiles',
      );
    }

    return {
      mode: 'profiles',
      clubId: clubIds[0],
      season,
      maxRequests: integer(
        values['max-requests'],
        '--max-requests',
        1,
        MAX_PROFILES_REQUEST_LIMIT,
        MAX_PROFILES_REQUEST_LIMIT,
      ),
      dryRun,
    };
  }

  return {
    mode: 'listings',
    clubId: clubIds[0],
    season,
    providerPlayerId:
      values['provider-player'] === undefined
        ? null
        : integer(
            values['provider-player'],
            '--provider-player',
            1,
            Number.MAX_SAFE_INTEGER,
            0,
          ),
    maxRequests: integer(
      values['max-requests'],
      '--max-requests',
      1,
      MAX_DIAGNOSTIC_REQUEST_LIMIT,
      DEFAULT_DIAGNOSTIC_REQUEST_LIMIT,
    ),
    dryRun,
  };
}

// --- Mapping -----------------------------------------------------------------

export const MAPPING_USAGE = `Usage:
  npm run map:api-football -- <command> [options]

Commands:
  suggest-clubs    Look for the API-Football teams of clubs without a mapping
                   [--club <id>]... [--limit <n>]
  suggest-players  Look for players in the squads of clubs with an approved
                   mapping
                   (--club <id>... | --player <id>...) [--search-profiles]
  list             Show mappings (no request)
                   --type player|club [--status <status>]...
  approve          Confirm one mapping (no request)
                   --type player|club --id <id> --provider-id <n>
                   --reviewed-by <name> [--note <text>]
  reject           Rule one mapping out, or revoke it (no request)
                   same options as approve
  review           Write the open player mappings of a club to a new file, to
                   decide on there (no request, changes no mapping)
                   --club <id> --out <file>
  approve-batch    Approve the mappings marked "approve" in such a file: all of
                   them, or none if one is refused (no request)
                   --file <file> --reviewed-by <name> [--dry-run]

Options:
  --club, --player     Application ids, e.g. t_2g37DO or p_0AJ3rl
  --limit <n>          Most clubs to look up (default ${DEFAULT_CLUB_LIMIT})
  --search-profiles    Also search by last name for players not in the squad;
                       takes up to 4 more requests for each
  --max-requests <n>   Most requests to send, retries included (default ${DEFAULT_RUN_REQUEST_LIMIT})
  --dry-run            For the suggest commands: count what would be looked up.
                       For approve-batch: check every selected mapping.
                       Sends no request and writes nothing
  --status             ${MAPPING_STATUSES.join(', ')}; repeatable
  --note               What the decision rests on. Required to approve a pair
                       that is not a corroborated suggestion
  --help               Show this message

Suggestions are never approved automatically.`;

export type MappingArgs =
  | {
      command: 'suggest-clubs';
      clubIds: string[] | null;
      limit: number;
      maxRequests: number;
      dryRun: boolean;
    }
  | {
      command: 'suggest-players';
      clubIds: string[] | null;
      playerIds: string[] | null;
      searchProfiles: boolean;
      maxRequests: number;
      dryRun: boolean;
    }
  | { command: 'list'; entity: MappedEntity; statuses: MappingStatus[] }
  | {
      command: 'approve' | 'reject';
      entity: MappedEntity;
      canonicalId: string;
      providerId: string;
      reviewedBy: string;
      note: string | null;
    }
  | { command: 'review'; clubId: string; out: string }
  | {
      command: 'approve-batch';
      file: string;
      reviewedBy: string;
      dryRun: boolean;
    };

const REQUEST_OPTIONS = {
  'max-requests': { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean' },
} as const;

const REVIEW_OPTIONS = {
  type: { type: 'string' },
  id: { type: 'string' },
  'provider-id': { type: 'string' },
  'reviewed-by': { type: 'string' },
  note: { type: 'string' },
  help: { type: 'boolean' },
} as const;

/** Null for --help. */
export function parseMappingArgs(argv: string[]): MappingArgs | null {
  const [command, ...rest] = argv;

  switch (command) {
    case '--help':
      return null;

    case 'suggest-clubs': {
      const { values } = parse(rest, {
        ...REQUEST_OPTIONS,
        club: { type: 'string', multiple: true },
        limit: { type: 'string' },
      });

      return values.help
        ? null
        : {
            command,
            clubIds: ids(values.club, '--club'),
            limit: integer(
              values.limit,
              '--limit',
              1,
              MAX_LIMIT,
              DEFAULT_CLUB_LIMIT,
            ),
            maxRequests: runRequests(values['max-requests']),
            dryRun: values['dry-run'] === true,
          };
    }

    case 'suggest-players': {
      const { values } = parse(rest, {
        ...REQUEST_OPTIONS,
        club: { type: 'string', multiple: true },
        player: { type: 'string', multiple: true },
        'search-profiles': { type: 'boolean' },
      });

      if (values.help) {
        return null;
      }

      const clubIds = ids(values.club, '--club');
      const playerIds = ids(values.player, '--player');

      if (clubIds === null && playerIds === null) {
        throw new ApiFootballArgsError('--club or --player is required');
      }

      return {
        command,
        clubIds,
        playerIds,
        searchProfiles: values['search-profiles'] === true,
        maxRequests: runRequests(values['max-requests']),
        dryRun: values['dry-run'] === true,
      };
    }

    case 'list': {
      const { values } = parse(rest, {
        type: { type: 'string' },
        status: { type: 'string', multiple: true },
        help: { type: 'boolean' },
      });

      return values.help
        ? null
        : {
            command,
            entity: choice(values.type, '--type', MAPPED_ENTITIES),
            statuses: values.status?.map((status) =>
              choice(status, '--status', MAPPING_STATUSES),
            ) ?? [...MAPPING_STATUSES],
          };
    }

    case 'approve':
    case 'reject': {
      const { values } = parse(rest, REVIEW_OPTIONS);

      if (values.help) {
        return null;
      }

      const providerId = required(values['provider-id'], '--provider-id');

      if (!/^[1-9]\d{0,14}$/.test(providerId)) {
        throw new ApiFootballArgsError(
          '--provider-id must be the numeric API-Football id',
        );
      }

      return {
        command,
        entity: choice(values.type, '--type', MAPPED_ENTITIES),
        canonicalId: required(values.id, '--id'),
        providerId,
        reviewedBy: required(values['reviewed-by'], '--reviewed-by'),
        note:
          values.note === undefined ? null : required(values.note, '--note'),
      };
    }

    case 'review': {
      const { values } = parse(rest, {
        // Repeatable only so that a second club is refused, not ignored.
        club: { type: 'string', multiple: true },
        out: { type: 'string' },
        help: { type: 'boolean' },
      });

      if (values.help) {
        return null;
      }

      const clubIds = ids(values.club, '--club') ?? [];

      if (clubIds.length !== 1) {
        throw new ApiFootballArgsError('exactly one --club is required');
      }

      return {
        command,
        clubId: clubIds[0],
        out: required(values.out, '--out'),
      };
    }

    case 'approve-batch': {
      const { values } = parse(rest, {
        file: { type: 'string' },
        'reviewed-by': { type: 'string' },
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean' },
      });

      return values.help
        ? null
        : {
            command,
            file: required(values.file, '--file'),
            reviewedBy: required(values['reviewed-by'], '--reviewed-by'),
            dryRun: values['dry-run'] === true,
          };
    }

    default:
      throw new ApiFootballArgsError(
        command === undefined
          ? 'A command is required'
          : `Unknown command: ${command}`,
      );
  }
}

// --- Readers -----------------------------------------------------------------

function parse<const T extends ParseArgsOptionsConfig>(
  args: string[],
  options: T,
) {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals: false });
  } catch (error: unknown) {
    throw new ApiFootballArgsError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

function required(value: string | undefined, flag: string): string {
  const trimmed = value?.trim();

  if (!trimmed) {
    throw new ApiFootballArgsError(`${flag} is required`);
  }

  return trimmed;
}

function ids(values: string[] | undefined, flag: string): string[] | null {
  return values
    ? [...new Set(values.map((value) => required(value, flag)))]
    : null;
}

function choice<T extends string>(
  value: string | undefined,
  flag: string,
  options: readonly T[],
): T {
  const found = options.find((option) => option === value);

  if (found === undefined) {
    throw new ApiFootballArgsError(
      `${flag} must be one of: ${options.join(', ')}`,
    );
  }

  return found;
}

function runRequests(value: string | undefined): number {
  return integer(
    value,
    '--max-requests',
    1,
    MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT,
    DEFAULT_RUN_REQUEST_LIMIT,
  );
}

function integer(
  value: string | undefined,
  flag: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  const number = Number(value);

  if (!/^\d+$/.test(value) || number < min || number > max) {
    throw new ApiFootballArgsError(
      `${flag} must be a whole number from ${min} to ${max}`,
    );
  }

  return number;
}
