UPDATE academy_players AS p
SET
    "mentoringSessions" = e.mentoring_sessions,
    "technicalReadiness" = e.technical_readiness,
    "tacticalReadiness" = e.tactical_readiness,
    "physicalReadiness" = e.physical_readiness,
    "consistentPerformance" = e.consistent_performance,
    "professionalConductAssessment" = e.professional_conduct,
    "feedbackAssessment" = e.feedback
FROM (
    VALUES
    (
        'ACA-001',
        8, TRUE, TRUE, TRUE, TRUE,
        'Demonstrates excellent professionalism,
        punctuality and leadership.',
        'Responds constructively to feedback and
        consistently implements coaching advice.'
    ),
    (
        'ACA-002',
        4, TRUE, TRUE, TRUE, FALSE,
        'Repeated disciplinary concerns and
        inconsistent training commitment.',
        'Frequently challenges coaching feedback
        without demonstrating improvement.'
    ),
    (
        'ACA-003',
        NULL, NULL, NULL, NULL, NULL,
        NULL,
        NULL
    ),
    (
        'ACA-004',
        7, TRUE, TRUE, TRUE, TRUE,
        'Professional, reliable and committed.',
        'Responds positively to coaching feedback.'
    ),
    (
        'ACA-005',
        9, TRUE, TRUE, FALSE, TRUE,
        'Demonstrates strong professional conduct.',
        'Actively incorporates coaching feedback
        into training and match performances.'
    ),
    (
        'ACA-006',
        6, FALSE, TRUE, TRUE, FALSE,
        'Positive attitude and good work ethic.',
        'Receptive to feedback but requires further
        technical development.'
    )
) AS e (
    player_id,
    mentoring_sessions,
    technical_readiness,
    tactical_readiness,
    physical_readiness,
    consistent_performance,
    professional_conduct,
    feedback
)
WHERE p."playerId" = e.player_id;