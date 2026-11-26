export type IngestedDocument = {
  documentId: string;
  sourceFilename: string;
  version: string;
  ingestedAt: string;
  pages: {
    pageNumber: number;
    text: string;
  }[];
};