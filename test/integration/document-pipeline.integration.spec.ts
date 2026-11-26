import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { DocumentIngestionService } from '../../src/documents/document-ingestion.service.js';
import { DocumentChunkingService } from '../../src/documents/document-chunking.service.js';

describe('Document pipeline integration', () => {
  const ingestionService = new DocumentIngestionService();
  const chunkingService = new DocumentChunkingService();

  it('chunks content extracted from a real policy PDF', async () => {
    const ingested = await ingestionService.ingest(
      resolve('documents/policies/promotion-policy.pdf'),
      'POL-001',
      '1.0',
    );

    const chunks = chunkingService.chunk(ingested, {
      chunkSize: 30,
      overlap: 5,
    });

    expect(chunks.length).toBeGreaterThan(1);

    chunks.forEach((chunk) => {
      expect(chunk.wordCount).toBeLessThanOrEqual(30);
      expect(chunk.documentId).toBe('POL-001');
      expect(chunk.sourceFilename).toBe('promotion-policy.pdf');
      expect(chunk.pageNumber).toBeGreaterThan(0);
      expect(chunk.text.length).toBeGreaterThan(0);
    });
  });
});