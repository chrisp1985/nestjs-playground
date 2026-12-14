import { Injectable } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { AcademyService } from '../../academy/academy.service.js';
import type { AgentTool } from '../types/agent-tool.type.js';
import { AcademyPlayerDto } from '../../academy/dto/academy-player-response.dto.js';

@Injectable()
export class AcademyPlayerTool implements AgentTool {
    constructor(
        private readonly academyService: AcademyService,
    ) {}

    readonly definition: Anthropic.Tool = {
        name: 'get_academy_player',
        description:
            'Retrieves academy player performance, mentoring, ' +
            'technical, tactical and physical readiness, ' +
            'professional conduct and coaching feedback evidence. ' +
            'Null values indicate unavailable evidence. ' +
            'False readiness values indicate an assessment ' +
            'that the player has not met that readiness criterion. ' +
            'The mentoringSessions field counts only completed ' +
            'mentoring sessions with an established senior player.',
        input_schema: {
            type: 'object',
            properties: {
                playerId: {
                    type: 'string',
                    description:
                        'The unique identifier of the academy player.',
                },
            },
            required: ['playerId'],
            additionalProperties: false,
        },
    };

    async execute(input: unknown): Promise<AcademyPlayerDto> {
        if (
            typeof input !== 'object' ||
            input === null ||
            !('playerId' in input) ||
            typeof input.playerId !== 'string' ||
            !input.playerId.trim() ||
            Object.keys(input).length !== 1
        ) {
            throw new Error(
                'A valid playerId is required',
            );
        }

        const player = await this.academyService.findOne(
            input.playerId.trim(),
        );

        return AcademyPlayerDto.fromEntity(player);
    }
}