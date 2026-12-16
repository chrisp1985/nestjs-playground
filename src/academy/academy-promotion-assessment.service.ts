import { Inject, Injectable } from '@nestjs/common';
import { AgentOrchestrationService } from '../agent/agent-orchestration.service.js';
import { ACADEMY_PROMOTION_TOOLS } from '../agent/agent-tool-sets.js';

import type { AgentEventHandler } from '../agent/types/agent-event.type.js';
import type { AgentRunUsage } from '../agent/types/agent-run.type.js';

import {
    parseAcademyPromotionAssessment,
    type AcademyPromotionAssessment,
} from './dto/academy-promotion-assessment.dto.js';

import { ACADEMY_PROMOTION_SYSTEM_PROMPT } from './prompts/academy-promotion.prompt.js';

export type AcademyPromotionAssessmentResult = {
    playerId: string;
    assessment: AcademyPromotionAssessment;
    usage: AgentRunUsage;
};

@Injectable()
export class AcademyPromotionAssessmentService {
    constructor(
        @Inject(AgentOrchestrationService)
        private readonly agent: Pick<
            AgentOrchestrationService,
            'run'
        >,
    ) {}

    async assess(
        playerId: string,
        onEvent?: AgentEventHandler,
    ): Promise<AcademyPromotionAssessmentResult> {
        if (
            typeof playerId !== 'string' ||
            !playerId.trim()
        ) {
            throw new Error('A valid playerId is required');
        }

        const subjectId = playerId.trim();

        const result = await this.agent.run(
            {
                systemPrompt:
                    ACADEMY_PROMOTION_SYSTEM_PROMPT,
                userPrompt:
                    `Assess the academy player with identifier ${JSON.stringify(subjectId)}`,
                allowedTools: ACADEMY_PROMOTION_TOOLS,
                maxIterations: 8,
                maxOutputTokensPerCall: 2048,
                maxToolCalls: 12,
                timeoutMs: 90_000,
            },
            onEvent,
        );

        let decoded: unknown;

        try {
            decoded = JSON.parse(result.response);
        } catch {
            throw new Error(
                'Agent returned invalid assessment JSON',
            );
        }

        const assessment =
            parseAcademyPromotionAssessment(decoded);

        const playerEvidence =
            result.successfulTools.filter(
                (tool) =>
                    tool.toolName === 'get_academy_player',
            );

        if (playerEvidence.length === 0) {
            throw new Error(
                'Assessment has no retrieved player evidence',
            );
        }

        for (const evidence of playerEvidence) {
            const player = evidence.result;

            if (
                typeof player !== 'object' ||
                player === null ||
                !('playerId' in player) ||
                player.playerId !== subjectId
            ) {
                throw new Error(
                    'Assessment contains evidence for an unexpected player',
                );
            }
        }

        const retrievedChunkIds = new Set<string>();

        for (const tool of result.successfulTools) {
            if (
                tool.toolName !== 'search_academy_policies' ||
                !Array.isArray(tool.result)
            ) {
                continue;
            }

            for (const chunk of tool.result as unknown[]) {
                if (
                    typeof chunk === 'object' &&
                    chunk !== null &&
                    'chunkId' in chunk &&
                    typeof chunk.chunkId === 'string'
                ) {
                    retrievedChunkIds.add(chunk.chunkId);
                }
            }
        }

        for (const chunkId of assessment.policyChunkIds) {
            if (!retrievedChunkIds.has(chunkId)) {
                throw new Error(
                    `Unverified policy citation: ${chunkId}`,
                );
            }
        }

        if (
            retrievedChunkIds.size > 0 &&
            assessment.policyChunkIds.length === 0
        ) {
            throw new Error(
                'Assessment must cite retrieved policy evidence',
            );
        }

        if (
            assessment.recommendation !==
                'insufficient_evidence' &&
            assessment.policyChunkIds.length === 0
        ) {
            throw new Error(
                'A definitive recommendation requires policy evidence',
            );
        }

        if (assessment.recommendation === 'recommend') {
            if (assessment.missingEvidence.length > 0) {
                throw new Error(
                    'Promotion cannot be recommended with missing evidence',
                );
            }

            const hasValidEvidence = playerEvidence.every(
                evidence =>
                    this.hasPositivePromotionEvidence(
                        evidence.result,
                    ),
            );

            if (!hasValidEvidence) {
                throw new Error(
                    'Promotion recommendation is not supported by player evidence',
                );
            }
        }        

        return {
            playerId: subjectId,
            assessment,
            usage: result.usage,
        };
    }

    private hasPositivePromotionEvidence(
        evidence: unknown,
    ): boolean {
        if (
            typeof evidence !== 'object' ||
            evidence === null
        ) {
            return false;
        }

        const player = evidence as Record<string, unknown>;

        const isIntegerInRange = (
            value: unknown,
            minimum: number,
            maximum = Number.MAX_SAFE_INTEGER,
        ): boolean =>
            typeof value === 'number' &&
            Number.isInteger(value) &&
            value >= minimum &&
            value <= maximum;

        const hasText = (value: unknown): boolean =>
            typeof value === 'string' &&
            value.trim().length > 0;

        return (
            isIntegerInRange(player.rating, 0, 100) &&
            isIntegerInRange(player.matchesAssessed, 1) &&
            isIntegerInRange(player.trainingAttendance, 0, 100) &&
            isIntegerInRange(player.disciplinaryIncidents, 0) &&
            isIntegerInRange(player.mentoringSessions, 0) &&
            player.technicalReadiness === true &&
            player.tacticalReadiness === true &&
            player.physicalReadiness === true &&
            player.consistentPerformance === true &&
            hasText(player.professionalConductAssessment) &&
            hasText(player.feedbackAssessment)
        );
    }    
}