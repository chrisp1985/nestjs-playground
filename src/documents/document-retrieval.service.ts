import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EmbeddingService } from '../embeddings/embedding.service.js';
import type { RetrievedDocumentChunk } from './types/retrieved-document-chunk.type.js';

@Injectable()
export class DocumentRetrievalService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly embeddingService: EmbeddingService,
  ) {}

  async retrieve(
    query: string,
    limit = 5,
  ): Promise<RetrievedDocumentChunk[]> {
    if (!query.trim()) {
      throw new Error('Search query must not be empty');
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Limit must be between 1 and 100');
    }

    const embedding = await this.embeddingService.embed(
      query,
      'query',
    );

    const results: RetrievedDocumentChunk[] =
      await this.dataSource.query(
        `SELECT
          chunk_id AS "chunkId",
          document_id AS "documentId",
          document_version AS "version",
          source_filename AS "sourceFilename",
          page_number AS "pageNumber",
          chunk_index AS "chunkIndex",
          text,
          1 - (embedding <=> $1::vector) AS similarity
        FROM document_chunks
        WHERE embedding_model = $2
        ORDER BY embedding <=> $1::vector ASC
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