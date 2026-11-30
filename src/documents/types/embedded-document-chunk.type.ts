import type { DocumentChunk } from './document-chunk.type.js';

export type EmbeddedDocumentChunk = DocumentChunk & {
  embedding: number[];
  embeddingModel: string;
};