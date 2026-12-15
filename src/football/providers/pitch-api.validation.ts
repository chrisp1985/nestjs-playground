import type {
    PitchApiMatch,
    PitchApiMatchesResponse,
    PitchApiTeam,
} from './pitch-api.types.js';

/**
 * Raised when a PitchAPI response does not match the expected shape.
 *
 * The message identifies the request path and the offending field, plus the
 * type that was received. Raw response values are deliberately not included,
 * and the API key is only ever sent as a header, so it never appears here.
 */
export class PitchApiValidationError extends Error {
    constructor(
        readonly endpoint: string,
        readonly field: string,
        readonly reason: string,
    ) {
        super(
            `PitchAPI response validation failed for ${endpoint}: ${field} ${reason}`,
        );
        this.name = 'PitchApiValidationError';
    }
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
    return (
        typeof value === 'object' && value !== null && !Array.isArray(value)
    );
}

function describe(value: unknown): string {
    if (value === undefined) {
        return 'missing';
    }

    if (value === null) {
        return 'null';
    }

    if (Array.isArray(value)) {
        return 'array';
    }

    if (typeof value === 'string' && value.trim().length === 0) {
        return 'blank string';
    }

    if (typeof value === 'number' && !Number.isFinite(value)) {
        return 'non-finite number';
    }

    return typeof value;
}

export function fail(
    endpoint: string,
    field: string,
    expected: string,
    value: unknown,
): never {
    throw new PitchApiValidationError(
        endpoint,
        field,
        `must be ${expected} (received ${describe(value)})`,
    );
}

export function requireObject(
    value: unknown,
    endpoint: string,
    field: string,
): JsonObject {
    if (!isObject(value)) {
        fail(endpoint, field, 'an object', value);
    }

    return value;
}

export function requireNonBlankString(
    value: unknown,
    endpoint: string,
    field: string,
): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
        fail(endpoint, field, 'a non-empty string', value);
    }

    return value;
}

export function requireNullableString(
    value: unknown,
    endpoint: string,
    field: string,
): string | null {
    if (value !== null && typeof value !== 'string') {
        fail(endpoint, field, 'a string or null', value);
    }

    return value;
}

function requireNullableScore(
    value: unknown,
    endpoint: string,
    field: string,
): number | null {
    if (value === null) {
        return null;
    }

    if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 0
    ) {
        fail(endpoint, field, 'a non-negative integer or null', value);
    }

    return value;
}

/**
 * Validates the `{ data: ... }` envelope shared by every PitchAPI endpoint
 * and returns its `data` value. Only the envelope is checked here; the shape
 * of `data` is the responsibility of the endpoint-specific parser.
 */
export function parsePitchApiEnvelope(
    body: unknown,
    endpoint: string,
): unknown {
    const envelope = requireObject(body, endpoint, 'response body');

    if (!('data' in envelope) || envelope.data === undefined) {
        fail(endpoint, 'data', 'present', undefined);
    }

    return envelope.data;
}

export function parseTeam(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiTeam {
    const team = requireObject(value, endpoint, field);

    return {
        id: requireNonBlankString(team.id, endpoint, `${field}.id`),
        name: requireNonBlankString(team.name, endpoint, `${field}.name`),
        image_url: requireNullableString(
            team.image_url,
            endpoint,
            `${field}.image_url`,
        ),
    };
}

function parseMatch(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiMatch {
    const match = requireObject(value, endpoint, field);

    const id = requireNonBlankString(match.id, endpoint, `${field}.id`);
    const date = requireNonBlankString(match.date, endpoint, `${field}.date`);
    const timeUtc = requireNonBlankString(
        match.time_utc,
        endpoint,
        `${field}.time_utc`,
    );
    const status = requireNonBlankString(
        match.status,
        endpoint,
        `${field}.status`,
    );
    const homeTeam = parseTeam(match.home_team, endpoint, `${field}.home_team`);
    const awayTeam = parseTeam(match.away_team, endpoint, `${field}.away_team`);

    if (homeTeam.id === awayTeam.id) {
        throw new PitchApiValidationError(
            endpoint,
            `${field}.away_team.id`,
            'must differ from home_team.id',
        );
    }

    return {
        id,
        date,
        time_utc: timeUtc,
        status,
        home_team: homeTeam,
        away_team: awayTeam,
        score_home: requireNullableScore(
            match.score_home,
            endpoint,
            `${field}.score_home`,
        ),
        score_away: requireNullableScore(
            match.score_away,
            endpoint,
            `${field}.score_away`,
        ),
    };
}

/**
 * Validates the `data` payload of the played-matches endpoint. Returns newly
 * built objects containing only the documented fields, so unexpected extra
 * properties from the provider are not carried further into the pipeline.
 */
export function parsePlayedMatchesResponse(
    data: unknown,
    endpoint: string,
): PitchApiMatchesResponse {
    const payload = requireObject(data, endpoint, 'data');

    if (!Array.isArray(payload.matches)) {
        fail(endpoint, 'data.matches', 'an array', payload.matches);
    }

    return {
        matches: payload.matches.map((match, index) =>
            parseMatch(match, endpoint, `data.matches[${index}]`),
        ),
    };
}
