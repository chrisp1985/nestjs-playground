CREATE TABLE IF NOT EXISTS academy_players (
    "playerId" VARCHAR(20) PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    age INTEGER NOT NULL CHECK (age > 0),
    position VARCHAR(2) NOT NULL
        CHECK (position IN ('GK', 'DF', 'MF', 'FW')),
    rating INTEGER CHECK (rating BETWEEN 0 AND 100),
    "matchesAssessed" INTEGER NOT NULL
        CHECK ("matchesAssessed" >= 0),
    "trainingAttendance" INTEGER
        CHECK ("trainingAttendance" BETWEEN 0 AND 100),
    "disciplinaryIncidents" INTEGER
        CHECK ("disciplinaryIncidents" >= 0),
    "coachAssessment" TEXT
);