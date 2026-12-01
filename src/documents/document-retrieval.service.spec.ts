import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { EmbeddingService } from '../embeddings/embedding.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';
import type { RetrievedDocumentChunk } from './types/retrieved-document-chunk.type.js';

describe('DocumentRetrievalService', () => {
  const query = vi.fn();
  const embed = vi.fn();

  const dataSource = {
    query,
  } as unknown as DataSource;

  const embeddingService: EmbeddingService = {
    model: 'voyage-4-lite',
    embed,
  };

  const embedding = Array(1024).fill(0.1);

  const retrievedChunk: RetrievedDocumentChunk = {
    chunkId: 'POL-001:1.0:1:0',
    documentId: 'POL-001',
    version: '1.0',
    sourceFilename: 'promotion-policy.pdf',
    pageNumber: 1,
    chunkIndex: 0,
    text: 'Players must demonstrate consistent performance.',
    similarity: 0.82,
  };

  let service: DocumentRetrievalService;

  beforeEach(() => {
    vi.resetAllMocks();

    embed.mockResolvedValue(embedding);
    query.mockResolvedValue([retrievedChunk]);

    service = new DocumentRetrievalService(
      dataSource,
      embeddingService,
    );
  });

  it('retrieves relevant document chunks', async () => {
    const search = 'When should a player be promoted?';

    const results = await service.retrieve(search, 3);

    expect(embed).toHaveBeenCalledWith(search, 'query');

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('ORDER BY embedding <=>'),
      [
        JSON.stringify(embedding),
        'voyage-4-lite',
        3,
      ],
    );

    expect(results).toEqual([retrievedChunk]);
  });

  it('rejects an empty search query', async () => {
    await expect(service.retrieve('')).rejects.toThrow('Search query must not be empty');
    expect(embed).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects an invalid limit', async () => {
    const search = 'When should a player be promoted?';    
    await expect(service.retrieve(search, 0)).rejects.toThrow('Limit must be between 1 and 100');    
    expect(embed).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();    
  });

  it('returns an empty array when no chunks are found', async () => {
    query.mockResolvedValueOnce([]);
    const search = 'When should a player be promoted?';
    expect(await service.retrieve(search, 3)).toHaveLength(0);
  });

  it('propagates an embedding provider failure', async () => {
    embed.mockRejectedValueOnce(
      new Error('Embedding provider unavailable'),
    );
    const search = 'When should a player be promoted?';
    
    await expect(service.retrieve(search, 3)).rejects.toThrow('Embedding provider unavailable');
    expect(query).not.toHaveBeenCalled();    
  });             
});