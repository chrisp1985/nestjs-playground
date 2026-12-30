import {
    CARRYING_KEYS,
    CREATION_KEYS,
    GOALKEEPING_KEYS,
    PASSING_KEYS,
    PLAYER_CREATION_KEYS,
    PLAYER_DEFENDING_KEYS,
    POSSESSION_VALUE_KEYS,
    TEAM_DEFENDING_KEYS,
    TEMPO_KEYS,
    TERRITORY_KEYS,
    type PitchApiAdvancedPlayerStats,
    type PitchApiAdvancedTeamStats,
    type PitchApiCreation,
    type PitchApiLineupPlayer,
    type PitchApiLineupSide,
    type PitchApiLineupSubstitute,
    type PitchApiMatchAdvancedPlayerStats,
    type PitchApiMatchAdvancedStats,
    type PitchApiMatchLineups,
    type PitchApiMatchPlayerStats,
    type PitchApiMetric,
    type PitchApiMetricGroup,
    type PitchApiPlayerStatsEntry,
    type PitchApiScaBreakdown,
    type PitchApiStandardStat,
    type PitchApiStandardStatGroup,
    type PitchApiStandardStatValue,
} from './pitch-api.types.js';
import {
    fail,
    parseTeam,
    requireNonBlankString,
    requireNullableString,
    requireObject,
} from './pitch-api.validation.js';

/*
 * Validators for the four match-detail endpoints. As with the played-matches
 * parser, each returns newly built objects holding only documented fields.
 *
 * Nullable fields must still be present: a missing field is treated as a
 * contract change rather than silently read as null. Zero is always kept as
 * zero; nothing here substitutes a default for an absent value.
 */

function requireArray(
    value: unknown,
    endpoint: string,
    field: string,
): unknown[] {
    if (!Array.isArray(value)) {
        fail(endpoint, field, 'an array', value);
    }

    return value;
}

function requireString(
    value: unknown,
    endpoint: string,
    field: string,
): string {
    if (typeof value !== 'string') {
        fail(endpoint, field, 'a string', value);
    }

    return value;
}

function requireNullableBoolean(
    value: unknown,
    endpoint: string,
    field: string,
): boolean | null {
    if (value !== null && typeof value !== 'boolean') {
        fail(endpoint, field, 'a boolean or null', value);
    }

    return value;
}

function requireNullableNumber(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiMetric {
    if (value === null) {
        return null;
    }

    if (typeof value !== 'number' || !Number.isFinite(value)) {
        fail(endpoint, field, 'a finite number or null', value);
    }

    return value;
}

function requireNullableInteger(
    value: unknown,
    endpoint: string,
    field: string,
): number | null {
    if (value === null) {
        return null;
    }

    if (typeof value !== 'number' || !Number.isInteger(value)) {
        fail(endpoint, field, 'an integer or null', value);
    }

    return value;
}

function requireNullableNonBlankString(
    value: unknown,
    endpoint: string,
    field: string,
): string | null {
    return value === null
        ? null
        : requireNonBlankString(value, endpoint, field);
}

function parseMetricGroup<const Keys extends readonly string[]>(
    value: unknown,
    keys: Keys,
    endpoint: string,
    field: string,
): PitchApiMetricGroup<Keys> {
    const group = requireObject(value, endpoint, field);
    const parsed: Record<string, PitchApiMetric> = {};

    for (const key of keys) {
        parsed[key] = requireNullableNumber(
            group[key],
            endpoint,
            `${field}.${key}`,
        );
    }

    return parsed as PitchApiMetricGroup<Keys>;
}

function parseScaBreakdown(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiScaBreakdown {
    const breakdown = requireObject(value, endpoint, field);
    const parsed: PitchApiScaBreakdown = {};

    for (const [key, count] of Object.entries(breakdown)) {
        if (
            typeof count !== 'number' ||
            !Number.isInteger(count) ||
            count < 0
        ) {
            fail(endpoint, `${field}.${key}`, 'a non-negative integer', count);
        }

        parsed[key] = count;
    }

    return parsed;
}

function parseCreation<const Keys extends readonly string[]>(
    value: unknown,
    keys: Keys,
    endpoint: string,
    field: string,
): PitchApiCreation<Keys> {
    const creation = requireObject(value, endpoint, field);

    return {
        ...parseMetricGroup(creation, keys, endpoint, field),
        sca_breakdown: parseScaBreakdown(
            creation.sca_breakdown,
            endpoint,
            `${field}.sca_breakdown`,
        ),
    };
}

function requireMatchId(
    payload: Record<string, unknown>,
    endpoint: string,
): string {
    return requireNonBlankString(payload.match_id, endpoint, 'data.match_id');
}

// --- Lineups ----------------------------------------------------------------

function parseLineupPlayer(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiLineupPlayer {
    const player = requireObject(value, endpoint, field);

    return {
        player_id: requireNonBlankString(
            player.player_id,
            endpoint,
            `${field}.player_id`,
        ),
        name: requireNonBlankString(player.name, endpoint, `${field}.name`),
        shirt_number: requireNullableString(
            player.shirt_number,
            endpoint,
            `${field}.shirt_number`,
        ),
        position_id: requireNullableInteger(
            player.position_id,
            endpoint,
            `${field}.position_id`,
        ),
        is_captain: requireNullableBoolean(
            player.is_captain,
            endpoint,
            `${field}.is_captain`,
        ),
        pitch_x: requireNullableNumber(
            player.pitch_x,
            endpoint,
            `${field}.pitch_x`,
        ),
        pitch_y: requireNullableNumber(
            player.pitch_y,
            endpoint,
            `${field}.pitch_y`,
        ),
    };
}

/*
 * PitchAPI occasionally sends an empty or whitespace-only name for a
 * substitute. That is treated as missing data and normalised to null, so the
 * mapper can look the name up elsewhere. The name must still be present and a
 * string, and every other field is validated exactly as for a starter.
 */
function parseLineupSubstitute(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiLineupSubstitute {
    const player = requireObject(value, endpoint, field);

    if (typeof player.name === 'string' && player.name.trim().length === 0) {
        // The placeholder only satisfies the shared parser; it is discarded.
        return {
            ...parseLineupPlayer({ ...player, name: '-' }, endpoint, field),
            name: null,
        };
    }

    return parseLineupPlayer(player, endpoint, field);
}

/*
 * PitchAPI sends an empty or whitespace-only coach name when the coach is
 * unknown. That carries no more information than a null coach, so it is
 * normalised to null. The coach must still be null or an object, and its name
 * must still be present and a string.
 */
function parseLineupCoach(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiLineupSide['coach'] {
    if (value === null) {
        return null;
    }

    const coach = requireObject(value, endpoint, field);
    const name = requireString(coach.name, endpoint, `${field}.name`);

    return name.trim().length === 0 ? null : { name };
}

function parseLineupSide(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiLineupSide {
    const side = requireObject(value, endpoint, field);
    const coach = parseLineupCoach(side.coach, endpoint, `${field}.coach`);

    return {
        formation: requireNullableNonBlankString(
            side.formation,
            endpoint,
            `${field}.formation`,
        ),
        confirmed: requireNullableBoolean(
            side.confirmed,
            endpoint,
            `${field}.confirmed`,
        ),
        coach,
        starters: requireArray(
            side.starters,
            endpoint,
            `${field}.starters`,
        ).map((player, index) =>
            parseLineupPlayer(player, endpoint, `${field}.starters[${index}]`),
        ),
        subs: requireArray(side.subs, endpoint, `${field}.subs`).map(
            (player, index) =>
                parseLineupSubstitute(
                    player,
                    endpoint,
                    `${field}.subs[${index}]`,
                ),
        ),
    };
}

export function parseMatchLineupsResponse(
    data: unknown,
    endpoint: string,
): PitchApiMatchLineups {
    const payload = requireObject(data, endpoint, 'data');

    return {
        match_id: requireMatchId(payload, endpoint),
        home_team: parseTeam(payload.home_team, endpoint, 'data.home_team'),
        away_team: parseTeam(payload.away_team, endpoint, 'data.away_team'),
        home: parseLineupSide(payload.home, endpoint, 'data.home'),
        away: parseLineupSide(payload.away, endpoint, 'data.away'),
    };
}

// --- Standard player statistics ---------------------------------------------

function parseStandardStatValue(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiStandardStatValue {
    const stat = requireObject(value, endpoint, field);
    const parsed: PitchApiStandardStatValue = {
        type: requireNonBlankString(stat.type, endpoint, `${field}.type`),
        value: requireNullableNumber(stat.value, endpoint, `${field}.value`),
    };

    // `total` is only sent for fraction types; keep it absent otherwise.
    if ('total' in stat) {
        parsed.total = requireNullableNumber(
            stat.total,
            endpoint,
            `${field}.total`,
        );
    }

    return parsed;
}

function parseStandardStat(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiStandardStat {
    const stat = requireObject(value, endpoint, field);

    return {
        key: requireString(stat.key, endpoint, `${field}.key`),
        stat: parseStandardStatValue(stat.stat, endpoint, `${field}.stat`),
    };
}

function parseStandardStatGroup(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiStandardStatGroup {
    const group = requireObject(value, endpoint, field);
    const stats = requireObject(group.stats, endpoint, `${field}.stats`);
    const parsedStats: Record<string, PitchApiStandardStat> = {};

    for (const [label, stat] of Object.entries(stats)) {
        parsedStats[label] = parseStandardStat(
            stat,
            endpoint,
            `${field}.stats[${JSON.stringify(label)}]`,
        );
    }

    return {
        key: requireNonBlankString(group.key, endpoint, `${field}.key`),
        title: requireString(group.title, endpoint, `${field}.title`),
        stats: parsedStats,
    };
}

function parsePlayerStatsEntry(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiPlayerStatsEntry {
    const entry = requireObject(value, endpoint, field);
    const player = requireObject(entry.player, endpoint, `${field}.player`);

    return {
        player: {
            id: requireNonBlankString(
                player.id,
                endpoint,
                `${field}.player.id`,
            ),
            name: requireNonBlankString(
                player.name,
                endpoint,
                `${field}.player.name`,
            ),
            position_id: requireNullableInteger(
                player.position_id,
                endpoint,
                `${field}.player.position_id`,
            ),
            image_url: requireNullableString(
                player.image_url,
                endpoint,
                `${field}.player.image_url`,
            ),
        },
        team_id: requireNonBlankString(
            entry.team_id,
            endpoint,
            `${field}.team_id`,
        ),
        stats: requireArray(entry.stats, endpoint, `${field}.stats`).map(
            (group, index) =>
                parseStandardStatGroup(
                    group,
                    endpoint,
                    `${field}.stats[${index}]`,
                ),
        ),
    };
}

/** The standard player statistics endpoint returns a bare array. */
export function parseMatchPlayerStatsResponse(
    data: unknown,
    endpoint: string,
): PitchApiMatchPlayerStats {
    return requireArray(data, endpoint, 'data').map((entry, index) =>
        parsePlayerStatsEntry(entry, endpoint, `data[${index}]`),
    );
}

// --- Advanced team statistics -----------------------------------------------

function parseAdvancedTeamStats(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiAdvancedTeamStats {
    const entry = requireObject(value, endpoint, field);
    const team = requireObject(entry.team, endpoint, `${field}.team`);

    return {
        team: {
            id: requireNonBlankString(team.id, endpoint, `${field}.team.id`),
            name: requireNonBlankString(
                team.name,
                endpoint,
                `${field}.team.name`,
            ),
        },
        actions: requireNullableNumber(
            entry.actions,
            endpoint,
            `${field}.actions`,
        ),
        possession_value: parseMetricGroup(
            entry.possession_value,
            POSSESSION_VALUE_KEYS,
            endpoint,
            `${field}.possession_value`,
        ),
        passing: parseMetricGroup(
            entry.passing,
            PASSING_KEYS,
            endpoint,
            `${field}.passing`,
        ),
        carrying: parseMetricGroup(
            entry.carrying,
            CARRYING_KEYS,
            endpoint,
            `${field}.carrying`,
        ),
        creation: parseCreation(
            entry.creation,
            CREATION_KEYS,
            endpoint,
            `${field}.creation`,
        ),
        defending: parseMetricGroup(
            entry.defending,
            TEAM_DEFENDING_KEYS,
            endpoint,
            `${field}.defending`,
        ),
        territory: parseMetricGroup(
            entry.territory,
            TERRITORY_KEYS,
            endpoint,
            `${field}.territory`,
        ),
        tempo: parseMetricGroup(
            entry.tempo,
            TEMPO_KEYS,
            endpoint,
            `${field}.tempo`,
        ),
    };
}

export function parseMatchAdvancedStatsResponse(
    data: unknown,
    endpoint: string,
): PitchApiMatchAdvancedStats {
    const payload = requireObject(data, endpoint, 'data');

    return {
        match_id: requireMatchId(payload, endpoint),
        teams: requireArray(payload.teams, endpoint, 'data.teams').map(
            (team, index) =>
                parseAdvancedTeamStats(team, endpoint, `data.teams[${index}]`),
        ),
    };
}

// --- Advanced player statistics ---------------------------------------------

function parseAdvancedPlayerStats(
    value: unknown,
    endpoint: string,
    field: string,
): PitchApiAdvancedPlayerStats {
    const entry = requireObject(value, endpoint, field);
    const player = requireObject(entry.player, endpoint, `${field}.player`);

    return {
        player: {
            id: requireNonBlankString(
                player.id,
                endpoint,
                `${field}.player.id`,
            ),
            name: requireNonBlankString(
                player.name,
                endpoint,
                `${field}.player.name`,
            ),
            shirt_number: requireNullableInteger(
                player.shirt_number,
                endpoint,
                `${field}.player.shirt_number`,
            ),
        },
        team_id: requireNonBlankString(
            entry.team_id,
            endpoint,
            `${field}.team_id`,
        ),
        minutes_played: requireNullableNumber(
            entry.minutes_played,
            endpoint,
            `${field}.minutes_played`,
        ),
        actions: requireNullableNumber(
            entry.actions,
            endpoint,
            `${field}.actions`,
        ),
        possession_value: parseMetricGroup(
            entry.possession_value,
            POSSESSION_VALUE_KEYS,
            endpoint,
            `${field}.possession_value`,
        ),
        passing: parseMetricGroup(
            entry.passing,
            PASSING_KEYS,
            endpoint,
            `${field}.passing`,
        ),
        carrying: parseMetricGroup(
            entry.carrying,
            CARRYING_KEYS,
            endpoint,
            `${field}.carrying`,
        ),
        creation: parseCreation(
            entry.creation,
            PLAYER_CREATION_KEYS,
            endpoint,
            `${field}.creation`,
        ),
        defending: parseMetricGroup(
            entry.defending,
            PLAYER_DEFENDING_KEYS,
            endpoint,
            `${field}.defending`,
        ),
        goalkeeping:
            entry.goalkeeping === null
                ? null
                : parseMetricGroup(
                      entry.goalkeeping,
                      GOALKEEPING_KEYS,
                      endpoint,
                      `${field}.goalkeeping`,
                  ),
    };
}

export function parseMatchAdvancedPlayerStatsResponse(
    data: unknown,
    endpoint: string,
): PitchApiMatchAdvancedPlayerStats {
    const payload = requireObject(data, endpoint, 'data');

    return {
        match_id: requireMatchId(payload, endpoint),
        sorted_by: requireNullableString(
            payload.sorted_by,
            endpoint,
            'data.sorted_by',
        ),
        players: requireArray(payload.players, endpoint, 'data.players').map(
            (player, index) =>
                parseAdvancedPlayerStats(
                    player,
                    endpoint,
                    `data.players[${index}]`,
                ),
        ),
    };
}
