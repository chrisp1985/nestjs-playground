import { Injectable } from "@nestjs/common";
import { DocumentIngestionService } from "./document-ingestion.service.js";
import { DocumentChunkingService } from "./document-chunking.service.js";
import { DocumentEmbeddingService } from "./document-embedding.service.js";
import { DocumentPersistenceService } from "./document-persistence.service.js";
import type { DocumentProcessingResult } from "./types/document-processing-result.type.js";
import type { IngestedDocument } from "./types/ingested-document.type.js";

@Injectable()
export class DocumentProcessingService {
  constructor(
    private readonly ingestion: DocumentIngestionService,
    private readonly chunking: DocumentChunkingService,
    private readonly embedding: DocumentEmbeddingService,
    private readonly persistence: DocumentPersistenceService,
  ) {}

  async process(
    filePath: string,
    documentId: string,
    version: string,
  ): Promise<DocumentProcessingResult> {
    const document = await this.ingestion.ingest(filePath, documentId, version);

    return this.processDocument(document);
  }

  async processBuffer(
    buffer: Buffer,
    sourceFilename: string,
    documentId: string,
    version: string,
  ): Promise<DocumentProcessingResult> {
    const document = await this.ingestion.ingestBuffer(
      buffer,
      sourceFilename,
      documentId,
      version,
    );

    return this.processDocument(document);
  }

  private async processDocument(
    document: IngestedDocument,
  ): Promise<DocumentProcessingResult> {
    const chunks = this.chunking.chunk(document, {
      chunkSize: 50,
      overlap: 10,
    });

    const embeddedChunks = await this.embedding.embedChunks(chunks);

    await this.persistence.saveChunks(embeddedChunks);

    return {
      documentId: document.documentId,
      version: document.version,
      sourceFilename: document.sourceFilename,
      pageCount: document.pages.length,
      chunkCount: embeddedChunks.length,
    };
  }
}
