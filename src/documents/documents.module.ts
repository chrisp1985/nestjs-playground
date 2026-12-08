import { Module } from '@nestjs/common';
import { EmbeddingModule } from '../embeddings/embedding.module.js';
import { DocumentIngestionService } from './document-ingestion.service.js';
import { DocumentChunkingService } from './document-chunking.service.js';
import { DocumentEmbeddingService } from './document-embedding.service.js';
import { DocumentPersistenceService } from './document-persistence.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { DocumentsController } from './documents.controller.js';
import { StorageModule } from '../storage/storage.module.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DocumentUpload } from './document-upload.entity.js';
import { DocumentUploadService } from './document-upload.service.js';
import {
    DocumentIngestionWorkerService,
} from './document-ingestion-worker.service.js';
import {
    DocumentIngestionConsumerService,
} from '../sqs/document-ingestion-consumer.service.js';

@Module({
  imports: [
    EmbeddingModule, 
    StorageModule, 
    TypeOrmModule.forFeature([DocumentUpload]),
  ],
  controllers: [DocumentsController],
  providers: [
      DocumentIngestionService,
      DocumentChunkingService,
      DocumentEmbeddingService,
      DocumentPersistenceService,
      DocumentRetrievalService,
      DocumentProcessingService,
      DocumentUploadService,
      DocumentIngestionWorkerService,
      DocumentIngestionConsumerService,
  ],
  exports: [
    DocumentIngestionService,
    DocumentChunkingService,
    DocumentEmbeddingService,
    DocumentPersistenceService,
    DocumentRetrievalService,
    DocumentProcessingService,
  ],
})
export class DocumentsModule {}