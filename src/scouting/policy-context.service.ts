import { Injectable } from '@nestjs/common';
import { DocumentRetrievalService } from '../documents/document-retrieval.service.js';
import type { RetrievedDocumentChunk } from '../documents/types/retrieved-document-chunk.type.js';

@Injectable()
export class PolicyContextService {
  constructor(
    private readonly retrieval: DocumentRetrievalService,
  ) {}

  async retrievePromotionPolicies(): Promise<RetrievedDocumentChunk[]> {
    const query =
      'Academy player promotion requirements, assessment criteria, evidence and approval process';

    return this.retrieval.retrieve(query, 5);
  }
}