import { Injectable } from '@nestjs/common';
import { EmbeddingService } from '../embeddings/embedding.service.js';
import type { DocumentChunk } from './types/document-chunk.type.js';
import type { EmbeddedDocumentChunk } from './types/embedded-document-chunk.type.js';

@Injectable()
export class DocumentEmbeddingService {
  constructor(
    private readonly embeddingService: EmbeddingService,
  ) {}

  async embedChunks(
    chunks: DocumentChunk[],
  ): Promise<EmbeddedDocumentChunk[]> {
    const embeddedChunks: EmbeddedDocumentChunk[] = [];

    for (const chunk of chunks) {
        const embedding = await this.embeddingService.embed(
            chunk.text,
            'document',
        );

      embeddedChunks.push({
        ...chunk,
        embedding,
        embeddingModel: this.embeddingService.model,
      });
    }

    return embeddedChunks;
  }
}