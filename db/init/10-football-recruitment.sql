BEGIN;

CREATE TABLE IF NOT EXISTS football_leagues (
    league_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    country TEXT
);

CREATE TABLE IF NOT EXISTS football_clubs (
    club_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    image_url TEXT
);

CREATE TABLE IF NOT EXISTS football_players (
    player_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    image_url TEXT
);

CREATE TABLE IF NOT EXISTS football_matches (
    match_id TEXT PRIMARY KEY,
    league_id TEXT NOT NULL
        REFERENCES football_leagues(league_id),
    season TEXT NOT NULL,
    kickoff_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL,
    home_club_id TEXT NOT NULL
        REFERENCES football_clubs(club_id),
    away_club_id TEXT NOT NULL
        REFERENCES football_clubs(club_id),
    home_score INTEGER,
    away_score INTEGER,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (home_club_id <> away_club_id)
);

CREATE TABLE IF NOT EXISTS football_team_stats (
    match_id TEXT NOT NULL
        REFERENCES football_matches(match_id),
    club_id TEXT NOT NULL
        REFERENCES football_clubs(club_id),
    formation TEXT,
    coach_name TEXT,
    lineup_confirmed BOOLEAN,
    advanced_stats JSONB,

    PRIMARY KEY (match_id, club_id)
);

CREATE TABLE IF NOT EXISTS football_lineups (
    match_id TEXT NOT NULL,
    player_id TEXT NOT NULL
        REFERENCES football_players(player_id),
    club_id TEXT NOT NULL,
    is_starter BOOLEAN NOT NULL,
    position_id INTEGER,
    shirt_number TEXT,
    is_captain BOOLEAN,
    pitch_x DOUBLE PRECISION,
    pitch_y DOUBLE PRECISION,

    PRIMARY KEY (match_id, player_id),

    FOREIGN KEY (match_id, club_id)
        REFERENCES football_team_stats(match_id, club_id)
);

CREATE TABLE IF NOT EXISTS football_player_stats (
    match_id TEXT NOT NULL,
    player_id TEXT NOT NULL
        REFERENCES football_players(player_id),
    club_id TEXT NOT NULL,
    minutes_played INTEGER,
    advanced_minutes_played INTEGER,
    goals INTEGER,
    assists INTEGER,
    rating DOUBLE PRECISION,
    expected_goals DOUBLE PRECISION,
    expected_assists DOUBLE PRECISION,
    standard_stats JSONB,
    advanced_stats JSONB,

    PRIMARY KEY (match_id, player_id),

    FOREIGN KEY (match_id, club_id)
        REFERENCES football_team_stats(match_id, club_id),

    CHECK (minutes_played >= 0),
    CHECK (advanced_minutes_played >= 0)
);

CREATE INDEX IF NOT EXISTS idx_football_matches_league_season
    ON football_matches (league_id, season);

CREATE INDEX IF NOT EXISTS idx_football_matches_home_club
    ON football_matches (home_club_id, kickoff_at);

CREATE INDEX IF NOT EXISTS idx_football_matches_away_club
    ON football_matches (away_club_id, kickoff_at);

CREATE INDEX IF NOT EXISTS idx_football_lineups_club
    ON football_lineups (club_id, player_id);

CREATE INDEX IF NOT EXISTS idx_football_lineups_position
    ON football_lineups (position_id);

CREATE INDEX IF NOT EXISTS idx_football_player_stats_player
    ON football_player_stats (player_id);

CREATE INDEX IF NOT EXISTS idx_football_player_stats_club
    ON football_player_stats (club_id);

CREATE INDEX IF NOT EXISTS idx_football_team_stats_club
    ON football_team_stats (club_id);

COMMIT;