export type RetrievedDocumentChunk = {
  chunkId: string;
  documentId: string;
  version: string;
  sourceFilename: string;
  pageNumber: number;
  chunkIndex: number;
  text: string;
  similarity: number;
};