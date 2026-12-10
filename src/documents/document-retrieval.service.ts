import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EmbeddingService } from '../embeddings/embedding.service.js';
import type { RetrievedDocumentChunk } from './types/retrieved-document-chunk.type.js';

export type DocumentRetrievalScope =
    | 'all'
    | 'active-academy-policies';

@Injectable()
export class DocumentRetrievalService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly embeddingService: EmbeddingService,
    ) {}

    async retrieve(
        query: string,
        limit = 5,
        scope: DocumentRetrievalScope = 'all',
    ): Promise<RetrievedDocumentChunk[]> {
        if (!query.trim()) {
            throw new Error('Search query must not be empty');
        }

        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw new Error('Limit must be between 1 and 100');
        }

        if (
            scope !== 'all' &&
            scope !== 'active-academy-policies'
        ) {
            throw new Error('Invalid document retrieval scope');
        }

        const scopeFilter =
            scope === 'active-academy-policies'
                ? `AND EXISTS (
                    SELECT 1
                    FROM academy_active_policies ap
                    WHERE ap.document_id = dc.document_id
                      AND ap.active_version = dc.document_version
                  )`
                : '';

        const embedding = await this.embeddingService.embed(
            query,
            'query',
        );

        const results: RetrievedDocumentChunk[] =
            await this.dataSource.query(
                `SELECT
                  dc.chunk_id AS "chunkId",
                  dc.document_id AS "documentId",
                  dc.document_version AS "version",
                  dc.source_filename AS "sourceFilename",
                  dc.page_number AS "pageNumber",
                  dc.chunk_index AS "chunkIndex",
                  dc.text,
                  1 - (dc.embedding <=> $1::vector) AS similarity
                FROM document_chunks dc
                WHERE dc.embedding_model = $2
                ${scopeFilter}
                ORDER BY dc.embedding <=> $1::vector ASC
                LIMIT $3`,
                [
                    JSON.stringify(embedding),
                    this.embeddingService.model,
                    limit,
                ],
            );

        return results;
    }
}