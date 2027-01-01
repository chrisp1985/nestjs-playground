-- Every decision a person made about an API-Football identity mapping.
--
-- The mapping tables only hold the latest decision about a pair. This log
-- keeps all of them: the application only ever adds to it, in the transaction
-- that changes the mapping.
--
-- Idempotent: runs after 13-api-football-evidence.sql on a fresh
-- installation, and can be applied to an existing database at any time:
--
--   docker exec -i nestjs-playground-postgres \
--     psql -U appuser -d players -v ON_ERROR_STOP=1 \
--     < db/init/14-identity-mapping-reviews.sql

BEGIN;

CREATE TABLE IF NOT EXISTS football_identity_mapping_reviews (
    review_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    provider_entity_id TEXT NOT NULL,
    canonical_id TEXT NOT NULL,
    decision TEXT NOT NULL,
    -- Null for a pair that was not stored before, and for a decision older
    -- than this table.
    previous_status TEXT,
    reviewed_by TEXT NOT NULL,
    reviewed_at TIMESTAMPTZ NOT NULL,
    review_note TEXT,
    -- What the mapping rested on when it was decided.
    match_evidence JSONB NOT NULL,
    -- Shared by decisions made together; null for a single one.
    batch_id UUID,

    CHECK (entity_type IN ('player', 'club')),
    CHECK (decision IN ('approved', 'rejected')),
    CHECK (BTRIM(reviewed_by) <> '')
);

CREATE INDEX IF NOT EXISTS idx_football_identity_mapping_reviews_pair
    ON football_identity_mapping_reviews
        (provider, entity_type, canonical_id, provider_entity_id);

-- Decisions that were not logged, because they are older than this table or were
-- made by an older build, as far as they are known: the latest one.
INSERT INTO football_identity_mapping_reviews (
    provider, entity_type, provider_entity_id, canonical_id, decision,
    reviewed_by, reviewed_at, review_note, match_evidence
)
SELECT
    m.provider, m.entity_type, m.provider_entity_id, m.canonical_id, m.status,
    m.reviewed_by, m.reviewed_at, m.review_note, m.match_evidence
FROM (
    SELECT provider, 'player' AS entity_type,
        provider_player_id AS provider_entity_id, player_id AS canonical_id,
        status, reviewed_by, reviewed_at, review_note, match_evidence
    FROM football_player_identity_mappings
    UNION ALL
    SELECT provider, 'club', provider_club_id, club_id,
        status, reviewed_by, reviewed_at, review_note, match_evidence
    FROM football_club_identity_mappings
) m
WHERE m.status IN ('approved', 'rejected')
  AND NOT EXISTS (
      SELECT 1
      FROM football_identity_mapping_reviews r
      WHERE r.provider = m.provider
        AND r.entity_type = m.entity_type
        AND r.provider_entity_id = m.provider_entity_id
        AND r.canonical_id = m.canonical_id
        AND r.decision = m.status
        AND r.reviewed_at = m.reviewed_at
  );

COMMIT;
