export type DocumentProcessingResult = {
  documentId: string;
  version: string;
  sourceFilename: string;
  pageCount: number;
  chunkCount: number;
};