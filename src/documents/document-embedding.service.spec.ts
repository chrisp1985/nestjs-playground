import { describe, it, expect } from 'vitest';
import { DocumentEmbeddingService } from './document-embedding.service.js';
import { FakeEmbeddingService } from '../embeddings/embedding.fake.service.js';
import type { DocumentChunk } from './types/document-chunk.type.js';

describe('DocumentEmbeddingService', () => {
  const provider = new FakeEmbeddingService();
  const service = new DocumentEmbeddingService(provider);

  const chunk: DocumentChunk = {
    chunkId: 'POL-001:1.0:1:0',
    documentId: 'POL-001',
    sourceFilename: 'promotion-policy.pdf',
    version: '1.0',
    pageNumber: 1,
    chunkIndex: 0,
    text: 'Players must demonstrate technical ability',
    wordCount: 5,
  };

  it('embeds a chunk while preserving its metadata', async () => {
    const result = await service.embedChunks([chunk]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject(chunk);
    expect(result[0].embedding).toHaveLength(4);
    expect(result[0].embeddingModel).toBe('fake-v1');
  });
});