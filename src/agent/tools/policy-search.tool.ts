import { Injectable } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { DocumentRetrievalService } from '../../documents/document-retrieval.service.js';
import type { RetrievedDocumentChunk } from '../../documents/types/retrieved-document-chunk.type.js';
import type { AgentTool } from '../types/agent-tool.type.js';

@Injectable()
export class PolicySearchTool implements AgentTool {
    constructor(
        private readonly retrievalService: DocumentRetrievalService,
    ) {}

    readonly definition: Anthropic.Tool = {
        name: 'search_academy_policies',
        description:
            'Searches ingested academy policy documents for promotion requirements, eligibility criteria, exceptions and approval processes. Returns relevant policy excerpts and their source references.',
        input_schema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description:
                        'A targeted semantic search query describing the policy evidence required.',
                    minLength: 1,
                    maxLength: 500,
                },
            },
            required: ['query'],
            additionalProperties: false,
        },
    };

    async execute(
        input: unknown,
    ): Promise<RetrievedDocumentChunk[]> {
        if (
            typeof input !== 'object' ||
            input === null ||
            !('query' in input) ||
            typeof input.query !== 'string' ||
            !input.query.trim() ||
            input.query.trim().length > 500 ||
            Object.keys(input).length !== 1
        ) {
            throw new Error('A valid search query is required');
        }

        return this.retrievalService.retrieve(
            input.query.trim(),
            5,
            'active-academy-policies',
        );
    }
}