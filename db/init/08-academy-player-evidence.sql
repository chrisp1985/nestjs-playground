ALTER TABLE academy_players
    ADD COLUMN IF NOT EXISTS "mentoringSessions"
        INTEGER CHECK ("mentoringSessions" >= 0),

    ADD COLUMN IF NOT EXISTS "technicalReadiness"
        BOOLEAN,

    ADD COLUMN IF NOT EXISTS "tacticalReadiness"
        BOOLEAN,

    ADD COLUMN IF NOT EXISTS "physicalReadiness"
        BOOLEAN,

    ADD COLUMN IF NOT EXISTS "consistentPerformance"
        BOOLEAN,

    ADD COLUMN IF NOT EXISTS "professionalConductAssessment"
        TEXT,

    ADD COLUMN IF NOT EXISTS "feedbackAssessment"
        TEXT;