export const PROMOTION_RECOMMENDATIONS = [
    'recommend',
    'do_not_recommend',
    'insufficient_evidence',
] as const;

export type PromotionRecommendation =
    typeof PROMOTION_RECOMMENDATIONS[number];

export type AcademyPromotionAssessment = {
    recommendation: PromotionRecommendation;
    summary: string;
    reasons: string[];
    missingEvidence: string[];
    policyChunkIds: string[];
};

function isStringArray(
    value: unknown,
): value is string[] {
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                typeof item === 'string' &&
                item.trim().length > 0,
        )
    );
}

export function parseAcademyPromotionAssessment(
    input: unknown,
): AcademyPromotionAssessment {
    if (
        typeof input !== 'object' ||
        input === null
    ) {
        throw new Error(
            'Invalid promotion assessment',
        );
    }

    const assessment =
        input as Record<string, unknown>;

    const recommendation =
        assessment.recommendation;

    if (
        recommendation !== 'recommend' &&
        recommendation !== 'do_not_recommend' &&
        recommendation !== 'insufficient_evidence'
    ) {
        throw new Error(
            'Invalid promotion recommendation',
        );
    }

    if (
        typeof assessment.summary !== 'string' ||
        !assessment.summary.trim()
    ) {
        throw new Error(
            'Invalid assessment summary',
        );
    }

    if (
        !isStringArray(assessment.reasons) ||
        assessment.reasons.length === 0 ||
        !isStringArray(assessment.missingEvidence) ||
        !isStringArray(assessment.policyChunkIds)
    ) {
        throw new Error(
            'Invalid assessment evidence',
        );
    }

    if (
        recommendation === 'insufficient_evidence' &&
        assessment.missingEvidence.length === 0
    ) {
        throw new Error(
            'Insufficient evidence must identify missing information',
        );
    }

    return {
        recommendation,
        summary: assessment.summary,
        reasons: assessment.reasons,
        missingEvidence: assessment.missingEvidence,
        policyChunkIds: assessment.policyChunkIds,
    };
}