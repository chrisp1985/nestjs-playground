import { Injectable } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { PDFParse } from 'pdf-parse';
import type { IngestedDocument } from './types/ingested-document.type.js';

@Injectable()
export class DocumentIngestionService {
  async ingest(
    filePath: string,
    documentId: string,
    version: string,
  ): Promise<IngestedDocument> {
    const buffer = await readFile(filePath);

    const parser = new PDFParse({
      data: buffer,
    });

    try {
      const result = await parser.getText();

      const pages = result.pages.map((page) => ({
        pageNumber: page.num,
        text: page.text.trim(),
      }));

      if (!pages.some((page) => page.text.trim().length > 0)) {
        throw new Error(
            `No extractable text found in ${basename(filePath)}`,
        );
      }

      return {
        documentId,
        sourceFilename: basename(filePath),
        version,
        ingestedAt: new Date().toISOString(),
        pages,
      };
    } finally {
      await parser.destroy();
    }
  }
}