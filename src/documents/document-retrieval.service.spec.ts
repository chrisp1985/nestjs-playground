import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import type { DataSource } from 'typeorm';
import type { EmbeddingService } from '../embeddings/embedding.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';
import type { RetrievedDocumentChunk } from './types/retrieved-document-chunk.type.js';

describe('DocumentRetrievalService', () => {
    const query = vi.fn();

    const dataSource = {
        query,
    } as unknown as DataSource;

    const embeddingService = {
        model: 'voyage-4-lite',
        embed: vi.fn<EmbeddingService['embed']>(),
    };

    const embedding = Array(1024).fill(0.1);

    const chunks: RetrievedDocumentChunk[] = [
        {
            chunkId: 'POL-001:2.0:1:0',
            documentId: 'POL-001',
            version: '2.0',
            sourceFilename: 'promotion-policy.pdf',
            pageNumber: 1,
            chunkIndex: 0,
            text: 'Players must demonstrate consistent performance.',
            similarity: 0.85,
        },
    ];

    let service: DocumentRetrievalService;

    beforeEach(() => {
        vi.resetAllMocks();

        embeddingService.embed.mockResolvedValue(embedding);
        query.mockResolvedValue(chunks);

        service = new DocumentRetrievalService(
            dataSource,
            embeddingService as unknown as EmbeddingService,
        );
    });

    it('retrieves relevant document chunks', async () => {
        const result = await service.retrieve(
            'Promotion requirements',
            5,
        );

        expect(embeddingService.embed).toHaveBeenCalledWith(
            'Promotion requirements',
            'query',
        );

        expect(query).toHaveBeenCalledWith(
            expect.stringContaining('ORDER BY dc.embedding <=>'),
            [
                JSON.stringify(embedding),
                embeddingService.model,
                5,
            ],
        );

        expect(result).toEqual(chunks);
    });

    it('rejects an empty search query', async () => {
        await expect(
            service.retrieve('   '),
        ).rejects.toThrow(
            'Search query must not be empty',
        );

        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(query).not.toHaveBeenCalled();
    });

    it('rejects an invalid limit', async () => {
        await expect(
            service.retrieve('Promotion requirements', 0),
        ).rejects.toThrow(
            'Limit must be between 1 and 100',
        );

        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(query).not.toHaveBeenCalled();
    });

    it('returns an empty array when no chunks are found', async () => {
        query.mockResolvedValue([]);

        const result = await service.retrieve(
            'Promotion requirements',
        );

        expect(result).toEqual([]);
    });

    it('propagates an embedding provider failure', async () => {
        embeddingService.embed.mockRejectedValue(
            new Error('Embedding provider unavailable'),
        );

        await expect(
            service.retrieve('Promotion requirements'),
        ).rejects.toThrow(
            'Embedding provider unavailable',
        );

        expect(query).not.toHaveBeenCalled();
    });

    it('restricts retrieval to active academy policies', async () => {
        const result = await service.retrieve(
            'Promotion requirements',
            5,
            'active-academy-policies',
        );

        expect(query).toHaveBeenCalledWith(
            expect.stringContaining(
                'FROM academy_active_policies ap',
            ),
            [
                JSON.stringify(embedding),
                embeddingService.model,
                5,
            ],
        );

        const executedSql = query.mock.calls[0][0];

        expect(executedSql).toContain(
            'ap.document_id = dc.document_id',
        );

        expect(executedSql).toContain(
            'ap.active_version = dc.document_version',
        );

        expect(result).toEqual(chunks);
    });

    it('does not restrict document retrieval by default', async () => {
        const result = await service.retrieve(
            'Promotion requirements',
            5,
        );

        expect(query).toHaveBeenCalledWith(
            expect.not.stringContaining(
                'academy_active_policies',
            ),
            [
                JSON.stringify(embedding),
                embeddingService.model,
                5,
            ],
        );

        expect(result).toEqual(chunks);
    });

    it('rejects an invalid retrieval scope', async () => {
        await expect(
            service.retrieve(
                'Promotion requirements',
                5,
                'invalid-scope' as never,
            ),
        ).rejects.toThrow(
            'Invalid document retrieval scope',
        );

        expect(embeddingService.embed).not.toHaveBeenCalled();
        expect(query).not.toHaveBeenCalled();
    });
});