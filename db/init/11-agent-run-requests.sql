-- Persisted input of an agent run, e.g. the validated criteria of a football
-- transfer analysis. Null for runs identified by "subjectId" alone (academy
-- promotion), so existing rows need no backfill.
--
-- Idempotent: runs after 07-agent-runs.sql on a fresh installation, and can
-- be applied to an existing database at any time:
--
--   docker exec -i nestjs-playground-postgres \
--     psql -U appuser -d players -v ON_ERROR_STOP=1 \
--     < db/init/11-agent-run-requests.sql

ALTER TABLE agent_runs
    ADD COLUMN IF NOT EXISTS request JSONB;
