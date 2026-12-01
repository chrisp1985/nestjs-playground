import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EmbeddedDocumentChunk } from './types/embedded-document-chunk.type.js';

@Injectable()
export class DocumentPersistenceService {
  constructor(private readonly dataSource: DataSource) {}

  async saveChunks(chunks: EmbeddedDocumentChunk[]): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      for (const chunk of chunks) {
        await manager.query(
          `INSERT INTO document_chunks (
            chunk_id,
            document_id,
            document_version,
            source_filename,
            page_number,
            chunk_index,
            text,
            embedding_model,
            embedding
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::vector)
          ON CONFLICT (chunk_id) DO UPDATE SET
            text = EXCLUDED.text,
            embedding_model = EXCLUDED.embedding_model,
            embedding = EXCLUDED.embedding`,
          [
            chunk.chunkId,
            chunk.documentId,
            chunk.version,
            chunk.sourceFilename,
            chunk.pageNumber,
            chunk.chunkIndex,
            chunk.text,
            chunk.embeddingModel,
            JSON.stringify(chunk.embedding),
          ],
        );
      }
    });
  }
}