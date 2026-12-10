import { Inject, Injectable } from '@nestjs/common';
import { AgentOrchestrationService } from '../agent/agent-orchestration.service.js';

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

        // Temporary guardrail:
        // Our current tools cannot establish completion
        // of the mandatory six mentoring sessions.
        if (assessment.recommendation === 'recommend') {
            throw new Error(
                'Promotion cannot be recommended with the current evidence tools',
            );
        }

        return {
            playerId: subjectId,
            assessment,
            usage: result.usage,
        };
    }
}