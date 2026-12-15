/*
 * Provider-independent football data, shaped after the tables in
 * db/init/10-football-recruitment.sql. Nothing here refers to a specific data
 * provider; provider responses are converted into these types by a mapper.
 *
 * Nullability follows the schema. `null` always means "not reported"; it is
 * never used for zero, and zero is never used for "not reported".
 */

/** A JSON value that can be stored in a JSONB column. */
export type FootballJsonValue =
    | string
    | number
    | boolean
    | null
    | FootballJsonValue[]
    | { [key: string]: FootballJsonValue };

export type FootballJsonObject = { [key: string]: FootballJsonValue };

/**
 * football_leagues. Supplied separately from the match dataset because the
 * provider's match-detail responses carry only the league identifier.
 */
export interface FootballLeague {
    leagueId: string;
    name: string;
    country: string | null;
}

/** football_clubs */
export interface FootballClub {
    clubId: string;
    name: string;
    imageUrl: string | null;
}

/** football_players */
export interface FootballPlayer {
    playerId: string;
    name: string;
    imageUrl: string | null;
}

/** football_matches (ingested_at is set by the database) */
export interface FootballMatch {
    matchId: string;
    leagueId: string;
    season: string;
    kickoffAt: Date;
    status: string;
    homeClubId: string;
    awayClubId: string;
    homeScore: number | null;
    awayScore: number | null;
}

/** football_team_stats */
export interface FootballTeamStats {
    matchId: string;
    clubId: string;
    formation: string | null;
    coachName: string | null;
    lineupConfirmed: boolean | null;
    /** Null when no advanced statistics were reported for the club. */
    advancedStats: FootballJsonObject | null;
}

/** football_lineups */
export interface FootballLineupEntry {
    matchId: string;
    playerId: string;
    clubId: string;
    isStarter: boolean;
    positionId: number | null;
    shirtNumber: string | null;
    isCaptain: boolean | null;
    pitchX: number | null;
    pitchY: number | null;
}

/** One standard statistic, kept in full for JSONB storage. */
export interface FootballStandardStat {
    /** Machine key; null when the provider sends none. */
    key: string | null;
    label: string;
    type: string;
    value: number | null;
    /** Present only for fraction statistics, e.g. 49 of 55 passes. */
    total?: number | null;
}

export interface FootballStandardStatGroup {
    key: string;
    title: string;
    stats: FootballStandardStat[];
}

/** football_player_stats */
export interface FootballPlayerStats {
    matchId: string;
    playerId: string;
    clubId: string;
    minutesPlayed: number | null;
    advancedMinutesPlayed: number | null;
    goals: number | null;
    assists: number | null;
    rating: number | null;
    expectedGoals: number | null;
    expectedAssists: number | null;
    /**
     * Null when the player had no standard statistics record at all; an empty
     * array when the record existed but contained no statistics.
     */
    standardStats: FootballStandardStatGroup[] | null;
    /** Null when the player had no advanced statistics record. */
    advancedStats: FootballJsonObject | null;
}

/** Everything needed to store one match, with clubs and players deduplicated. */
export interface FootballMatchDataset {
    match: FootballMatch;
    clubs: FootballClub[];
    players: FootballPlayer[];
    teamStats: FootballTeamStats[];
    lineups: FootballLineupEntry[];
    playerStats: FootballPlayerStats[];
}
