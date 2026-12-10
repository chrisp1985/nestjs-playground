import {
    describe,
    it,
    expect,
    vi,
    beforeEach,
} from 'vitest';
import { PolicySearchTool } from './policy-search.tool.js';
import type { DocumentRetrievalService } from '../../documents/document-retrieval.service.js';
import type { RetrievedDocumentChunk } from '../../documents/types/retrieved-document-chunk.type.js';

describe('PolicySearchTool', () => {
    const retrievalService = {
        retrieve: vi.fn<DocumentRetrievalService['retrieve']>(),
    };

    const tool = new PolicySearchTool(
        retrievalService as unknown as DocumentRetrievalService,
    );

    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('retrieves relevant policy evidence', async () => {
        const chunks: RetrievedDocumentChunk[] = [
            {
                chunkId: 'POL-001:1.0:1:0',
                documentId: 'POL-001',
                version: '1.0',
                sourceFilename: 'promotion-policy.pdf',
                pageNumber: 1,
                chunkIndex: 0,
                text: 'Players must achieve a minimum rating of 80.',
                similarity: 0.82,
            },
        ];

        retrievalService.retrieve.mockResolvedValue(chunks);

        const result = await tool.execute({
            query: 'Minimum rating for promotion',
        });

        expect(result).toEqual(chunks);

        expect(retrievalService.retrieve)
            .toHaveBeenCalledWith(
                'Minimum rating for promotion',
                5,
                'active-academy-policies',
            );
    });

    it('returns empty evidence when no results are found', async () => {
        retrievalService.retrieve.mockResolvedValue([]);

        const result = await tool.execute({
            query: 'Promotion requirements',
        });

        expect(result).toEqual([]);
    });

    it('trims whitespace from the query', async () => {
        retrievalService.retrieve.mockResolvedValue([]);

        await tool.execute({
            query: '  Promotion requirements  ',
        });

        expect(retrievalService.retrieve)
            .toHaveBeenCalledWith(
                'Promotion requirements',
                5,
                'active-academy-policies',
            );
    });

    it.each([
        null,
        undefined,
        {},
        { query: 123 },
        { query: '' },
        { query: '   ' },
        { query: 'a'.repeat(501) },
        { query: 'Promotion', limit: 100 },
    ])('rejects invalid input: %j', async (input) => {
        await expect(tool.execute(input))
            .rejects.toThrow(
                'A valid search query is required',
            );

        expect(retrievalService.retrieve)
            .not.toHaveBeenCalled();
    });

    it('propagates retrieval errors', async () => {
        retrievalService.retrieve.mockRejectedValue(
            new Error('Embedding service unavailable'),
        );

        await expect(
            tool.execute({
                query: 'Promotion requirements',
            }),
        ).rejects.toThrow(
            'Embedding service unavailable',
        );
    });
});