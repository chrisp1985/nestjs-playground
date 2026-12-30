export interface PitchApiResponse<T> {
    data: T;
}

export interface PitchApiTeam {
    id: string;
    name: string;
    image_url: string | null;
}

export interface PitchApiMatch {
    id: string;
    date: string;
    time_utc: string;
    status: string;
    home_team: PitchApiTeam;
    away_team: PitchApiTeam;
    score_home: number | null;
    score_away: number | null;
}

export interface PitchApiMatchesResponse {
    matches: PitchApiMatch[];
}

// ---------------------------------------------------------------------------
// Match-detail endpoints
//
// Shapes were established from live responses for a completed 2026/2027
// Premier League match. Metric key lists are declared once as constants so the
// compile-time contracts and the runtime validators cannot drift apart.
// ---------------------------------------------------------------------------

/** A numeric metric. `null` means the provider reported no value. */
export type PitchApiMetric = number | null;

export type PitchApiMetricGroup<Keys extends readonly string[]> = {
    [Key in Keys[number]]: PitchApiMetric;
};

// --- GET /matches/{id}/lineups ---------------------------------------------

export interface PitchApiLineupPlayer {
    player_id: string;
    name: string;
    shirt_number: string | null;
    position_id: number | null;
    is_captain: boolean | null;
    pitch_x: number | null;
    pitch_y: number | null;
}

/** `name` is null when the provider sent a blank one. */
export interface PitchApiLineupSubstitute extends Omit<
    PitchApiLineupPlayer,
    'name'
> {
    name: string | null;
}

export interface PitchApiLineupSide {
    formation: string | null;
    confirmed: boolean | null;
    coach: { name: string } | null;
    starters: PitchApiLineupPlayer[];
    subs: PitchApiLineupSubstitute[];
}

export interface PitchApiMatchLineups {
    match_id: string;
    home_team: PitchApiTeam;
    away_team: PitchApiTeam;
    home: PitchApiLineupSide;
    away: PitchApiLineupSide;
}

// --- GET /matches/{id}/players ---------------------------------------------

/**
 * A single standard statistic. `type` is open-ended (observed: integer,
 * double, boolean, fantasyPoints, fractionWithPercentage). `total` is only
 * sent for fraction types, e.g. accurate passes 49 of 55.
 */
export interface PitchApiStandardStatValue {
    type: string;
    value: PitchApiMetric;
    total?: PitchApiMetric;
}

export interface PitchApiStandardStat {
    /** Machine key, e.g. `minutes_played`. Observed blank for "Shotmap". */
    key: string;
    stat: PitchApiStandardStatValue;
}

export interface PitchApiStandardStatGroup {
    key: string;
    title: string;
    /** Keyed by the human-readable label, e.g. "Minutes played". */
    stats: Record<string, PitchApiStandardStat>;
}

export interface PitchApiStandardPlayer {
    id: string;
    name: string;
    position_id: number | null;
    image_url: string | null;
}

export interface PitchApiPlayerStatsEntry {
    player: PitchApiStandardPlayer;
    team_id: string;
    /** Empty for squad members who did not play. */
    stats: PitchApiStandardStatGroup[];
}

export type PitchApiMatchPlayerStats = PitchApiPlayerStatsEntry[];

// --- Shared advanced metric groups -----------------------------------------

export const POSSESSION_VALUE_KEYS = [
    'xt_total',
    'vaep_total',
    'vaep_offensive',
    'vaep_defensive',
    'pv_total',
    'pv_offensive',
    'pv_defensive',
] as const;

export const PASSING_KEYS = [
    'passes',
    'pass_accuracy',
    'progressive_passes',
    'progressive_pass_distance',
    'passes_into_box',
    'key_passes',
    'assists',
    'through_balls',
    'crosses',
    'switches',
] as const;

export const CARRYING_KEYS = [
    'carries',
    'carry_distance',
    'progressive_carries',
    'progressive_carry_distance',
    'carries_into_final_third',
    'carries_into_box',
    'take_ons',
    'take_ons_won',
    'miscontrols',
    'dispossessed',
] as const;

export const CREATION_KEYS = [
    'sca',
    'gca',
    'chances_created',
    'second_assists',
    'xag',
] as const;

export const PLAYER_CREATION_KEYS = [
    ...CREATION_KEYS,
    'xg_chain',
    'xg_buildup',
] as const;

export const PLAYER_DEFENDING_KEYS = [
    'tackles',
    'interceptions',
    'blocks',
    'clearances',
    'duels_won',
    'aerials',
    'aerials_won',
] as const;

export const TEAM_DEFENDING_KEYS = [
    ...PLAYER_DEFENDING_KEYS,
    'ppda',
    'opponent_passes',
    'defensive_actions',
    'challenges',
    'avg_defensive_action_x',
    'high_turnovers',
    'counterpress_regains_5s',
    'ball_recovery_time',
] as const;

export const TERRITORY_KEYS = [
    'possession_pct',
    'field_tilt',
    'final_third_entries',
    'box_entries',
    'avg_action_x',
] as const;

export const TEMPO_KEYS = [
    'passes_per_sequence',
    'sequence_time',
    'direct_speed',
    'buildup_attacks',
    'direct_attacks',
] as const;

export const GOALKEEPING_KEYS = [
    'claims',
    'claims_won',
    'claim_rate',
    'sweeper_actions',
    'distributions',
    'launches',
    'launch_pct',
    'avg_pass_length',
    'distribution_accuracy',
] as const;

/**
 * Shot-creating action breakdown. Sparse: the provider omits zero-count
 * categories for players (but sends them for teams), so it is kept as an
 * open record rather than a fixed key list.
 */
export type PitchApiScaBreakdown = Record<string, number>;

export type PitchApiCreation<Keys extends readonly string[]> =
    PitchApiMetricGroup<Keys> & { sca_breakdown: PitchApiScaBreakdown };

// --- GET /matches/{id}/advanced --------------------------------------------

export interface PitchApiAdvancedTeamStats {
    team: { id: string; name: string };
    actions: PitchApiMetric;
    possession_value: PitchApiMetricGroup<typeof POSSESSION_VALUE_KEYS>;
    passing: PitchApiMetricGroup<typeof PASSING_KEYS>;
    carrying: PitchApiMetricGroup<typeof CARRYING_KEYS>;
    creation: PitchApiCreation<typeof CREATION_KEYS>;
    defending: PitchApiMetricGroup<typeof TEAM_DEFENDING_KEYS>;
    territory: PitchApiMetricGroup<typeof TERRITORY_KEYS>;
    tempo: PitchApiMetricGroup<typeof TEMPO_KEYS>;
}

export interface PitchApiMatchAdvancedStats {
    match_id: string;
    teams: PitchApiAdvancedTeamStats[];
}

// --- GET /matches/{id}/advanced/players ------------------------------------

export interface PitchApiAdvancedPlayerStats {
    player: { id: string; name: string; shirt_number: number | null };
    team_id: string;
    /** Includes stoppage time, so it can differ from the standard figure. */
    minutes_played: PitchApiMetric;
    actions: PitchApiMetric;
    possession_value: PitchApiMetricGroup<typeof POSSESSION_VALUE_KEYS>;
    passing: PitchApiMetricGroup<typeof PASSING_KEYS>;
    carrying: PitchApiMetricGroup<typeof CARRYING_KEYS>;
    creation: PitchApiCreation<typeof PLAYER_CREATION_KEYS>;
    defending: PitchApiMetricGroup<typeof PLAYER_DEFENDING_KEYS>;
    /** Null for outfield players. */
    goalkeeping: PitchApiMetricGroup<typeof GOALKEEPING_KEYS> | null;
}

export interface PitchApiMatchAdvancedPlayerStats {
    match_id: string;
    sorted_by: string | null;
    players: PitchApiAdvancedPlayerStats[];
}
