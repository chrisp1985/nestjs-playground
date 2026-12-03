import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { PolicyContextService } from './policy-context.service.js';
import { DocumentRetrievalService } from '../documents/document-retrieval.service.js';
import type { RetrievedDocumentChunk } from '../documents/types/retrieved-document-chunk.type.js';

describe('PolicyContextService', () => {
  const retrieval = {
    retrieve: vi.fn(),
  };

  const chunk: RetrievedDocumentChunk = {
    chunkId: 'POL-001:1.0:1:0',
    documentId: 'POL-001',
    version: '1.0',
    sourceFilename: 'promotion-policy.pdf',
    pageNumber: 1,
    chunkIndex: 0,
    text: 'Players must demonstrate consistent performance.',
    similarity: 0.82,
  };

  let service: PolicyContextService;

  beforeEach(async () => {
    vi.resetAllMocks();

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          PolicyContextService,
          {
            provide: DocumentRetrievalService,
            useValue: retrieval,
          },
        ],
      }).compile();

    service = module.get(PolicyContextService);
  });

  it('retrieves relevant promotion policy chunks', async () => {
    retrieval.retrieve.mockResolvedValue([chunk]);

    const result =
      await service.retrievePromotionPolicies();

    expect(retrieval.retrieve).toHaveBeenCalledTimes(1);

    expect(retrieval.retrieve).toHaveBeenCalledWith(
      'Academy player promotion requirements, assessment criteria, evidence and approval process',
      5,
    );

    expect(result).toEqual([chunk]);
  });

  it('returns an empty array when no policy chunks are found', async () => {
    retrieval.retrieve.mockResolvedValue([]);
    
    const result = await service.retrievePromotionPolicies();
    expect(result).toEqual([]);
  });  

  it('propagates a document retrieval failure', async () => {
    retrieval.retrieve.mockRejectedValue(new Error('Test Error'));
    
    await expect(service.retrievePromotionPolicies()).rejects.toThrow('Test Error');
  });
});