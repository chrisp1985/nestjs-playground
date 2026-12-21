-- League results: the final score of every finished match in a league season,
-- as reported by the provider's played-matches listing. Used to calculate
-- club records and an unofficial league table.
--
-- Deliberately independent of the detailed match tables in
-- 10-football-recruitment.sql: no foreign keys to football_leagues,
-- football_clubs or football_matches, and club and league names are stored
-- here, so results ingestion never writes to, or depends on, the detailed
-- match ingestion.
--
-- Idempotent: runs after 11-agent-run-requests.sql on a fresh installation,
-- and can be applied to an existing database at any time:
--
--   docker exec -i nestjs-playground-postgres \
--     psql -U appuser -d players -v ON_ERROR_STOP=1 \
--     < db/init/12-football-league-results.sql

BEGIN;

-- One row per league season: the latest stored provider snapshot and how
-- much of the provider's listing it covers.
CREATE TABLE IF NOT EXISTS football_league_result_snapshots (
    league_id TEXT NOT NULL,
    season TEXT NOT NULL,
    league_name TEXT NOT NULL,
    league_country TEXT,
    -- When the provider listing behind the stored results was fetched.
    fetched_at TIMESTAMPTZ NOT NULL,
    -- When this league season was first stored.
    first_stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- When the latest snapshot was stored, whether or not anything changed.
    stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- When a result was last added, changed or removed.
    results_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Entries in the provider listing, duplicates included.
    provider_match_count INTEGER NOT NULL,
    duplicate_match_count INTEGER NOT NULL,
    excluded_not_finished_count INTEGER NOT NULL,
    excluded_missing_score_count INTEGER NOT NULL,
    excluded_invalid_kickoff_count INTEGER NOT NULL,
    -- Count of excluded matches by provider status, e.g. {"postponed": 2}.
    excluded_statuses JSONB NOT NULL DEFAULT '{}'::jsonb,
    result_count INTEGER NOT NULL,

    PRIMARY KEY (league_id, season),

    CHECK (provider_match_count >= 0),
    CHECK (duplicate_match_count >= 0),
    CHECK (excluded_not_finished_count >= 0),
    CHECK (excluded_missing_score_count >= 0),
    CHECK (excluded_invalid_kickoff_count >= 0),
    CHECK (result_count >= 0),
    CHECK (jsonb_typeof(excluded_statuses) = 'object')
);

CREATE TABLE IF NOT EXISTS football_league_results (
    league_id TEXT NOT NULL,
    season TEXT NOT NULL,
    match_id TEXT NOT NULL,
    kickoff_at TIMESTAMPTZ NOT NULL,
    home_club_id TEXT NOT NULL,
    home_club_name TEXT NOT NULL,
    away_club_id TEXT NOT NULL,
    away_club_name TEXT NOT NULL,
    home_score INTEGER NOT NULL,
    away_score INTEGER NOT NULL,
    first_stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- When the stored values last changed.
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (league_id, season, match_id),

    FOREIGN KEY (league_id, season)
        REFERENCES football_league_result_snapshots (league_id, season)
        ON DELETE CASCADE,

    CHECK (home_club_id <> away_club_id),
    CHECK (home_score >= 0),
    CHECK (away_score >= 0)
);

CREATE INDEX IF NOT EXISTS idx_football_league_results_home_club
    ON football_league_results (league_id, season, home_club_id);

CREATE INDEX IF NOT EXISTS idx_football_league_results_away_club
    ON football_league_results (league_id, season, away_club_id);

COMMIT;
