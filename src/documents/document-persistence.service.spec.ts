import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { DocumentPersistenceService } from './document-persistence.service.js';
import type { EmbeddedDocumentChunk } from './types/embedded-document-chunk.type.js';

describe('DocumentPersistenceService', () => {
  const query = vi.fn();

  const transaction = vi.fn(
    async (callback: (manager: { query: typeof query }) => Promise<void>) => {
      await callback({ query });
    },
  );

  const dataSource = {
    transaction,
  } as unknown as DataSource;

  const chunk: EmbeddedDocumentChunk = {
    chunkId: 'POL-001:1.0:1:0',
    documentId: 'POL-001',
    sourceFilename: 'promotion-policy.pdf',
    version: '1.0',
    pageNumber: 1,
    chunkIndex: 0,
    text: 'Players must demonstrate consistent performance.',
    wordCount: 6,
    embeddingModel: 'voyage-4-lite',
    embedding: Array(1024).fill(0.1),
  };

  let service: DocumentPersistenceService;

  beforeEach(() => {
    vi.clearAllMocks();
    query.mockReset();
    query.mockResolvedValue([]);

    service = new DocumentPersistenceService(dataSource);
  });

  it('persists an embedded document chunk', async () => {
    await service.saveChunks([chunk]);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(1);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO document_chunks'),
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
  });

  it('persists multiple chunks within one transaction', async () => {
    const secondChunk: EmbeddedDocumentChunk = {
        ...chunk,
        chunkId: 'POL-001:1.0:1:1',
        chunkIndex: 1,
    };
    await service.saveChunks([chunk, secondChunk]);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(2);
  });      

  it('propagates a database failure rather than silently swallowing it', async () => {
    query.mockRejectedValueOnce(
      new Error('Database unavailable'),
    );    
    await expect(service.saveChunks([chunk])).rejects.toThrow('Database unavailable');  
  });      
});