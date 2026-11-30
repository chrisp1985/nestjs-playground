import { Module } from '@nestjs/common';
import { EmbeddingModule } from '../embeddings/embedding.module.js';
import { DocumentIngestionService } from './document-ingestion.service.js';
import { DocumentChunkingService } from './document-chunking.service.js';
import { DocumentEmbeddingService } from './document-embedding.service.js';

@Module({
  imports: [EmbeddingModule],
  providers: [
    DocumentIngestionService,
    DocumentChunkingService,
    DocumentEmbeddingService,
  ],
  exports: [
    DocumentIngestionService,
    DocumentChunkingService,
    DocumentEmbeddingService,
  ],
})
export class DocumentsModule {}