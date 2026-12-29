-- Supplementary recruitment evidence from API-Football: identity mappings,
-- dates of birth, transfer histories, images and the request ledger.
--
-- PitchAPI ids stay the canonical ids of the application. Evidence is stored
-- under the provider's own ids and only reaches a canonical player or club
-- through an approved mapping, resolved when it is read. Revoking a mapping
-- therefore withdraws its evidence at once, and approving a club mapping makes
-- transfers that are already stored usable without another request.
--
-- Idempotent: runs after 12-football-league-results.sql on a fresh
-- installation, and can be applied to an existing database at any time:
--
--   docker exec -i nestjs-playground-postgres \
--     psql -U appuser -d players -v ON_ERROR_STOP=1 \
--     < db/init/13-api-football-evidence.sql

BEGIN;

-- --- Identity mappings ------------------------------------------------------
--
-- One row for each pair that was ever considered.
--
-- suggested: one candidate, corroborated by more than its name.
-- ambiguous: several candidates, or nothing but a name. Unresolved.
-- approved:  a named person confirmed it. The only status that is used.
-- rejected:  a named person ruled it out, or revoked it. Never suggested again.

CREATE TABLE IF NOT EXISTS football_player_identity_mappings (
    provider TEXT NOT NULL,
    provider_player_id TEXT NOT NULL,
    player_id TEXT NOT NULL
        REFERENCES football_players (player_id),
    provider_name TEXT,
    status TEXT NOT NULL,
    -- What the suggestion rests on; empty for a pair entered by hand.
    match_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    -- When a complete ingestion of this player last finished.
    last_ingested_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (provider, provider_player_id, player_id),

    CHECK (status IN ('suggested', 'ambiguous', 'approved', 'rejected')),
    -- Nothing is approved or rejected without somebody's name on it.
    CHECK (
        status NOT IN ('approved', 'rejected')
        OR (COALESCE(BTRIM(reviewed_by), '') <> '' AND reviewed_at IS NOT NULL)
    ),
    CHECK (jsonb_typeof(match_evidence) = 'object')
);

-- An approved mapping is one to one, in both directions.
CREATE UNIQUE INDEX IF NOT EXISTS uq_football_player_mapping_provider_approved
    ON football_player_identity_mappings (provider, provider_player_id)
    WHERE status = 'approved';

CREATE UNIQUE INDEX IF NOT EXISTS uq_football_player_mapping_player_approved
    ON football_player_identity_mappings (provider, player_id)
    WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS football_club_identity_mappings (
    provider TEXT NOT NULL,
    provider_club_id TEXT NOT NULL,
    club_id TEXT NOT NULL
        REFERENCES football_clubs (club_id),
    provider_name TEXT,
    status TEXT NOT NULL,
    match_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (provider, provider_club_id, club_id),

    CHECK (status IN ('suggested', 'ambiguous', 'approved', 'rejected')),
    CHECK (
        status NOT IN ('approved', 'rejected')
        OR (COALESCE(BTRIM(reviewed_by), '') <> '' AND reviewed_at IS NOT NULL)
    ),
    CHECK (jsonb_typeof(match_evidence) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_football_club_mapping_provider_approved
    ON football_club_identity_mappings (provider, provider_club_id)
    WHERE status = 'approved';

CREATE UNIQUE INDEX IF NOT EXISTS uq_football_club_mapping_club_approved
    ON football_club_identity_mappings (provider, club_id)
    WHERE status = 'approved';

-- --- Evidence ---------------------------------------------------------------

-- One row for each date of birth a provider ever gave for a player. If the
-- provider changes it, both rows stay, and the observation times tell which
-- one it gives now.
CREATE TABLE IF NOT EXISTS football_player_birth_evidence (
    evidence_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_player_id TEXT NOT NULL,
    date_of_birth DATE NOT NULL,
    source TEXT NOT NULL,
    reference TEXT NOT NULL,
    first_observed_at TIMESTAMPTZ NOT NULL,
    last_observed_at TIMESTAMPTZ NOT NULL,

    UNIQUE (provider, provider_player_id, date_of_birth),

    CHECK (last_observed_at >= first_observed_at)
);

-- One row for each distinct transfer a provider ever listed for a player,
-- including those the analysis cannot use, exactly as the provider gave it.
CREATE TABLE IF NOT EXISTS football_player_transfer_evidence (
    evidence_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_player_id TEXT NOT NULL,
    -- The provider's date, type and clubs, which identify the entry.
    entry_key TEXT NOT NULL,
    -- The date as given, and as a date: null if missing or not a real date.
    provider_date TEXT,
    transfer_date DATE,
    -- The type as given, which can be a fee such as "€ 10M". A historical fee
    -- is not a valuation: it is kept for review and never read as a figure.
    provider_type TEXT,
    transfer_type TEXT NOT NULL,
    from_provider_club_id TEXT,
    from_provider_club_name TEXT,
    to_provider_club_id TEXT,
    to_provider_club_name TEXT,
    provider_updated_at TIMESTAMPTZ,
    source TEXT NOT NULL,
    reference TEXT NOT NULL,
    first_observed_at TIMESTAMPTZ NOT NULL,
    last_observed_at TIMESTAMPTZ NOT NULL,
    -- When a later listing no longer had it. Kept for review, no longer used.
    withdrawn_at TIMESTAMPTZ,

    UNIQUE (provider, provider_player_id, entry_key),

    CHECK (transfer_type IN ('permanent', 'loan', 'not_stated')),
    CHECK (last_observed_at >= first_observed_at)
);

-- --- Images -----------------------------------------------------------------

-- Player photos and club badges, for display only. Apart from the evidence,
-- so that nothing about scoring ever reads them.
CREATE TABLE IF NOT EXISTS football_provider_images (
    provider TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    provider_entity_id TEXT NOT NULL,
    image_url TEXT NOT NULL,
    source TEXT NOT NULL,
    reference TEXT NOT NULL,
    first_observed_at TIMESTAMPTZ NOT NULL,
    last_observed_at TIMESTAMPTZ NOT NULL,

    PRIMARY KEY (provider, entity_type, provider_entity_id),

    CHECK (entity_type IN ('player_photo', 'club_badge')),
    CHECK (image_url LIKE 'https://%')
);

-- --- Request ledger ---------------------------------------------------------

-- One row for each request attempt, retries included, written before it is
-- sent. The budget is counted from it, across processes and restarts.
CREATE TABLE IF NOT EXISTS football_provider_requests (
    request_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider TEXT NOT NULL,
    -- Path and query. The API key is a header, so it is never in here.
    endpoint TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_football_provider_requests_recent
    ON football_provider_requests (provider, requested_at);

COMMIT;
