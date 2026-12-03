import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { DocumentProcessingService } from './document-processing.service.js';
import { DocumentIngestionService } from './document-ingestion.service.js';
import { DocumentChunkingService } from './document-chunking.service.js';
import { DocumentEmbeddingService } from './document-embedding.service.js';
import { DocumentPersistenceService } from './document-persistence.service.js';
import type { IngestedDocument } from './types/ingested-document.type.js';
import type { DocumentChunk } from './types/document-chunk.type.js';
import type { EmbeddedDocumentChunk } from './types/embedded-document-chunk.type.js';

describe('DocumentProcessingService', () => {
  const ingestion = {
    ingest: vi.fn(),
  };

  const chunking = {
    chunk: vi.fn(),
  };

  const embedding = {
    embedChunks: vi.fn(),
  };

  const persistence = {
    saveChunks: vi.fn(),
  };

  const document: IngestedDocument = {
    documentId: 'POL-001',
    version: '1.0',
    sourceFilename: 'promotion-policy.pdf',
    ingestedAt: '2026-12-03T12:00:00Z',
    pages: [
      {
        pageNumber: 1,
        text: 'Players must demonstrate consistent performance.',
      },
    ],
  };

  const chunk: DocumentChunk = {
    chunkId: 'POL-001:1.0:1:0',
    documentId: document.documentId,
    version: document.version,
    sourceFilename: document.sourceFilename,
    pageNumber: 1,
    chunkIndex: 0,
    text: document.pages[0].text,
    wordCount: 5,
  };

  const embeddedChunk: EmbeddedDocumentChunk = {
    ...chunk,
    embeddingModel: 'voyage-4-lite',
    embedding: Array(1024).fill(0.1),
  };

  let service: DocumentProcessingService;

  beforeEach(async () => {
    vi.resetAllMocks();

    ingestion.ingest.mockResolvedValue(document);
    chunking.chunk.mockReturnValue([chunk]);
    embedding.embedChunks.mockResolvedValue([embeddedChunk]);
    persistence.saveChunks.mockResolvedValue(undefined);

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          DocumentProcessingService,
          {
            provide: DocumentIngestionService,
            useValue: ingestion,
          },
          {
            provide: DocumentChunkingService,
            useValue: chunking,
          },
          {
            provide: DocumentEmbeddingService,
            useValue: embedding,
          },
          {
            provide: DocumentPersistenceService,
            useValue: persistence,
          },
        ],
      }).compile();

    service = module.get(DocumentProcessingService);
  });

  it('processes and persists a document successfully', async () => {
    const result = await service.process(
      'documents/policies/promotion-policy.pdf',
      'POL-001',
      '1.0',
    );

    expect(ingestion.ingest).toHaveBeenCalledWith(
      'documents/policies/promotion-policy.pdf',
      'POL-001',
      '1.0',
    );

    expect(chunking.chunk).toHaveBeenCalledWith(
      document,
      { chunkSize: 50, overlap: 10 },
    );

    expect(embedding.embedChunks).toHaveBeenCalledWith(
      [chunk],
    );

    expect(persistence.saveChunks).toHaveBeenCalledWith(
      [embeddedChunk],
    );

    expect(result).toEqual({
      documentId: 'POL-001',
      version: '1.0',
      sourceFilename: 'promotion-policy.pdf',
      pageCount: 1,
      chunkCount: 1,
    });
  });

  it('throws an error when ingestion fails.', async () => {
    ingestion.ingest.mockRejectedValueOnce(new Error('Ingestion Error'));
    await expect(service.process(
      'documents/policies/promotion-policy.pdf',
      'POL-001',
      '1.0',
    )).rejects.toThrow(new Error('Ingestion Error')); 
    
    expect(embedding.embedChunks).not.toHaveBeenCalled();
    expect(persistence.saveChunks).not.toHaveBeenCalled();    
  });

  it('throws an error when embedding fails.', async () => {
    embedding.embedChunks.mockRejectedValueOnce(new Error('Embedding Error'));
    await expect(service.process(
      'documents/policies/promotion-policy.pdf',
      'POL-001',
      '1.0',
    )).rejects.toThrow('Embedding Error');
    
    expect(ingestion.ingest).toHaveBeenCalledWith(
      'documents/policies/promotion-policy.pdf',
      'POL-001',
      '1.0',
    );

    expect(chunking.chunk).toHaveBeenCalledWith(
      document,
      { chunkSize: 50, overlap: 10 },
    );

    expect(embedding.embedChunks).toHaveBeenCalledWith(
      [chunk],
    );
    
    expect(persistence.saveChunks).not.toHaveBeenCalled();    
  });

  it('throws an error when persistence fails.', async () => {
    persistence.saveChunks.mockRejectedValueOnce(new Error('Persistence Error'));
    await expect(service.process(
      'documents/policies/promotion-policy.pdf',
      'POL-001',
      '1.0',
    )).rejects.toThrow('Persistence Error');     

    expect(ingestion.ingest).toHaveBeenCalledWith(
      'documents/policies/promotion-policy.pdf',
      'POL-001',
      '1.0',
    );

    expect(chunking.chunk).toHaveBeenCalledWith(
      document,
      { chunkSize: 50, overlap: 10 },
    );

    expect(embedding.embedChunks).toHaveBeenCalledWith(
      [chunk],
    );    

    expect(persistence.saveChunks).toHaveBeenCalledWith(
      [embeddedChunk],
    );
  });
});