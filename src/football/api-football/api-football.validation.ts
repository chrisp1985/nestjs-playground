import { ApiFootballValidationError } from './api-football.errors.js';
import type {
  ApiFootballPlayerProfile,
  ApiFootballSquadPlayer,
  ApiFootballTeam,
  ApiFootballTransfer,
  ApiFootballTransferClub,
  ApiFootballTransferHistory,
} from './api-football.types.js';

/*
 * Runtime validation of API-Football v3 responses. Fields the provider is
 * known to leave empty become null; a value of the wrong type, or a missing
 * identifier, fails the response. Only the fields used are carried on.
 */

type JsonObject = Record<string, unknown>;

export interface ApiFootballEnvelope {
  /** Provider errors by code. It reports them with HTTP 200, too. */
  errors: Record<string, string>;
  /** From 1; 0 pages are reported as 1. */
  totalPages: number;
  response: unknown[];
}

class Reader {
  constructor(private readonly endpoint: string) {}

  fail(field: string, expected: string): never {
    throw new ApiFootballValidationError(this.endpoint, field, expected);
  }

  object(value: unknown, field: string): JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as JsonObject)
      : this.fail(field, 'an object');
  }

  array(value: unknown, field: string): unknown[] {
    return Array.isArray(value) ? value : this.fail(field, 'an array');
  }

  id(value: unknown, field: string): number {
    return Number.isSafeInteger(value) && (value as number) > 0
      ? (value as number)
      : this.fail(field, 'a positive integer');
  }

  optionalId(value: unknown, field: string): number | null {
    // The provider also uses 0 for "none".
    return value === null || value === undefined || value === 0
      ? null
      : this.id(value, field);
  }

  text(value: unknown, field: string): string {
    return (
      this.optionalText(value, field) ?? this.fail(field, 'a non-empty string')
    );
  }

  /** A blank string says as little as null does. */
  optionalText(value: unknown, field: string): string | null {
    if (value === null || value === undefined) {
      return null;
    }

    return typeof value === 'string'
      ? value.trim() || null
      : this.fail(field, 'a string or null');
  }

  /** Dropped unless it is an https URL: it only ever serves for display. */
  imageUrl(value: unknown): string | null {
    if (typeof value !== 'string' || !URL.canParse(value)) {
      return null;
    }

    const url = new URL(value);

    return url.protocol === 'https:' ? url.href : null;
  }
}

export function parseEnvelope(
  body: unknown,
  endpoint: string,
): ApiFootballEnvelope {
  const read = new Reader(endpoint);
  const envelope = read.object(body, 'response body');
  const errors = providerErrors(envelope.errors, read);

  // With an error, the rest of the envelope is not relied on.
  if (Object.keys(errors).length > 0) {
    return { errors, totalPages: 1, response: [] };
  }

  const paging =
    envelope.paging === undefined || envelope.paging === null
      ? { total: 1 }
      : read.object(envelope.paging, 'paging');
  const total = paging.total;

  if (!Number.isSafeInteger(total) || (total as number) < 0) {
    read.fail('paging.total', 'a non-negative integer');
  }

  return {
    errors,
    totalPages: Math.max(1, total as number),
    response: read.array(envelope.response, 'response'),
  };
}

/** An empty array without errors, otherwise an object of messages by code. */
function providerErrors(value: unknown, read: Reader): Record<string, string> {
  if (value === undefined || value === null) {
    return {};
  }

  const entries = Object.entries(
    Array.isArray(value) ? value : read.object(value, 'errors'),
  );

  return Object.fromEntries(
    entries.map(([code, message]) => [
      code,
      typeof message === 'string' ? message : 'unspecified',
    ]),
  );
}

export function parseTeams(
  response: unknown[],
  endpoint: string,
): ApiFootballTeam[] {
  const read = new Reader(endpoint);

  return response.map((entry, index) => {
    const field = `response[${index}].team`;
    const team = read.object(
      read.object(entry, `response[${index}]`).team,
      field,
    );

    return {
      id: read.id(team.id, `${field}.id`),
      name: read.text(team.name, `${field}.name`),
      country: read.optionalText(team.country, `${field}.country`),
      national: team.national === true,
    };
  });
}

export function parsePlayerProfiles(
  response: unknown[],
  endpoint: string,
): ApiFootballPlayerProfile[] {
  const read = new Reader(endpoint);

  return response.map((entry, index) => {
    const field = `response[${index}].player`;
    const player = read.object(
      read.object(entry, `response[${index}]`).player,
      field,
    );
    const birth =
      player.birth === null || player.birth === undefined
        ? {}
        : read.object(player.birth, `${field}.birth`);

    return {
      id: read.id(player.id, `${field}.id`),
      name: read.optionalText(player.name, `${field}.name`),
      firstName: read.optionalText(player.firstname, `${field}.firstname`),
      lastName: read.optionalText(player.lastname, `${field}.lastname`),
      birthDate: read.optionalText(birth.date, `${field}.birth.date`),
      photoUrl: read.imageUrl(player.photo),
    };
  });
}

/** The squad of one team; empty when the provider has none. */
export function parseSquad(
  response: unknown[],
  endpoint: string,
  teamId: number,
): ApiFootballSquadPlayer[] {
  const read = new Reader(endpoint);

  return response.flatMap((entry, index) => {
    const field = `response[${index}]`;
    const squad = read.object(entry, field);
    const team = read.object(squad.team, `${field}.team`);

    if (read.id(team.id, `${field}.team.id`) !== teamId) {
      read.fail(`${field}.team.id`, 'the requested team');
    }

    return read
      .array(squad.players, `${field}.players`)
      .map((value, position) => {
        const at = `${field}.players[${position}]`;
        const player = read.object(value, at);

        return {
          id: read.id(player.id, `${at}.id`),
          name: read.text(player.name, `${at}.name`),
          shirtNumber: read.optionalId(player.number, `${at}.number`),
        };
      });
  });
}

/** The history of one player; empty when the provider has none. */
export function parseTransferHistory(
  response: unknown[],
  endpoint: string,
  playerId: number,
): ApiFootballTransferHistory {
  const read = new Reader(endpoint);
  const updates: Date[] = [];
  const transfers = response.flatMap((entry, index) => {
    const field = `response[${index}]`;
    const history = read.object(entry, field);
    const player = read.object(history.player, `${field}.player`);

    if (read.id(player.id, `${field}.player.id`) !== playerId) {
      read.fail(`${field}.player.id`, 'the requested player');
    }

    const update = new Date(
      read.optionalText(history.update, `${field}.update`) ?? Number.NaN,
    );

    if (!Number.isNaN(update.getTime())) {
      updates.push(update);
    }

    return read
      .array(history.transfers, `${field}.transfers`)
      .map((value, position) =>
        transfer(value, `${field}.transfers[${position}]`, read),
      );
  });

  return { updatedAt: updates.at(0) ?? null, transfers };
}

function transfer(
  value: unknown,
  field: string,
  read: Reader,
): ApiFootballTransfer {
  const entry = read.object(value, field);
  const teams = read.object(entry.teams, `${field}.teams`);
  const club = (side: 'in' | 'out'): ApiFootballTransferClub => {
    if (teams[side] === null || teams[side] === undefined) {
      return { id: null, name: null, logoUrl: null };
    }

    const at = `${field}.teams.${side}`;
    const team = read.object(teams[side], at);

    return {
      id: read.optionalId(team.id, `${at}.id`),
      name: read.optionalText(team.name, `${at}.name`),
      logoUrl: read.imageUrl(team.logo),
    };
  };

  return {
    date: read.optionalText(entry.date, `${field}.date`),
    type: read.optionalText(entry.type, `${field}.type`),
    from: club('out'),
    to: club('in'),
  };
}
