import { Module } from '@nestjs/common';
import { EmbeddingModule } from '../embeddings/embedding.module.js';
import { DocumentIngestionService } from './document-ingestion.service.js';
import { DocumentChunkingService } from './document-chunking.service.js';
import { DocumentEmbeddingService } from './document-embedding.service.js';
import { DocumentPersistenceService } from './document-persistence.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';

@Module({
  imports: [EmbeddingModule],
  providers: [
    DocumentIngestionService,
    DocumentChunkingService,
    DocumentEmbeddingService,
    DocumentPersistenceService,
    DocumentRetrievalService,
  ],
  exports: [
    DocumentIngestionService,
    DocumentChunkingService,
    DocumentEmbeddingService,
    DocumentPersistenceService,
    DocumentRetrievalService,
  ],
})
export class DocumentsModule {}