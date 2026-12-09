INSERT INTO academy_players (
    "playerId",
    name,
    age,
    position,
    rating,
    "matchesAssessed",
    "trainingAttendance",
    "disciplinaryIncidents",
    "coachAssessment"
)
VALUES
(
    'ACA-001', 'Oliver Bennett', 19, 'MF',
    88, 22, 98, 0,
    'Consistently strong performances. Excellent work ethic,
    leadership and tactical awareness.'
),
(
    'ACA-002', 'Lucas Morgan', 18, 'FW',
    92, 20, 74, 4,
    'Exceptional finishing ability but inconsistent training
    commitment and repeated disciplinary concerns.'
),
(
    'ACA-003', 'Ethan Clarke', 17, 'DF',
    84, 2, NULL, NULL,
    NULL
),
(
    'ACA-004', 'Noah Davies', 19, 'GK',
    79, 24, 97, 0,
    'Reliable goalkeeper with excellent commitment.
    Distribution under pressure requires improvement.'
),
(
    'ACA-005', 'Jacob Wilson', 18, 'MF',
    83, 18, 96, 0,
    'Strong technical ability and improving decision making.
    Physical development remains an area of focus.'
),
(
    'ACA-006', 'Theo Richardson', 17, 'FW',
    65, 16, 93, 0,
    'Positive attitude and willingness to learn.
    Technical ability requires further development.'
)
ON CONFLICT ("playerId") DO NOTHING;