CREATE TABLE IF NOT EXISTS agent_runs (
    "runId" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "runType" VARCHAR(100) NOT NULL,
    "subjectId" VARCHAR(255) NOT NULL,

    status VARCHAR(30) NOT NULL DEFAULT 'queued'
        CHECK (
            status IN (
                'queued',
                'processing',
                'completed',
                'failed'
            )
        ),

    result JSONB,
    "errorMessage" TEXT,

    "processingToken" UUID,
    "processingExpiresAt" TIMESTAMPTZ,

    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "startedAt" TIMESTAMPTZ,
    "completedAt" TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_subject
    ON agent_runs ("runType", "subjectId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS agent_run_events (
    "runId" UUID NOT NULL
        REFERENCES agent_runs ("runId") ON DELETE CASCADE,

    sequence INTEGER NOT NULL CHECK (sequence > 0),
    "eventType" VARCHAR(100) NOT NULL,
    payload JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY ("runId", sequence)
);