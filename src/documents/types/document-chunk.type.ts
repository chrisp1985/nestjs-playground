export type DocumentChunk = {
  chunkId: string;
  documentId: string;
  sourceFilename: string;
  version: string;
  pageNumber: number;
  chunkIndex: number;
  text: string;
  wordCount: number;
};