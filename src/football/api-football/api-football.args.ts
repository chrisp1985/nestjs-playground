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

Options:
  --club, --player     Application ids, e.g. t_2g37DO or p_0AJ3rl
  --limit <n>          Most clubs to look up (default ${DEFAULT_CLUB_LIMIT})
  --search-profiles    Also search by last name for players not in the squad;
                       takes up to 4 more requests for each
  --max-requests <n>   Most requests to send, retries included (default ${DEFAULT_RUN_REQUEST_LIMIT})
  --dry-run            For the suggest commands: count what would be looked up.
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
