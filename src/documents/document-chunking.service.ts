import { Injectable } from '@nestjs/common';
import type { IngestedDocument } from './types/ingested-document.type.js';
import type { DocumentChunk } from './types/document-chunk.type.js';
import type { ChunkingOptions } from './types/chunking-options.type.js';

@Injectable()
export class DocumentChunkingService {
  chunk(
    document: IngestedDocument,
    options: ChunkingOptions = {
      chunkSize: 150,
      overlap: 25,
    }
  ): DocumentChunk[] {
    const { chunkSize, overlap } = options;

    if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
        throw new Error('Chunk size must be a positive integer');
    }

    if (!Number.isInteger(overlap) ||overlap < 0 ||overlap >= chunkSize) {
        throw new Error('Overlap must be non-negative and smaller than chunk size');
    }

    const chunks: DocumentChunk[] = [];
    const step = chunkSize - overlap;

    for (const page of document.pages) {
        const words = page.text
            .split(/\s+/)
            .filter(Boolean);

        let chunkIndex = 0;

        for (let start = 0; start < words.length; start += step) {
            const chunkWords = words.slice(start, start + chunkSize,);
            chunks.push({
                chunkId: `${document.documentId}:${document.version}:${page.pageNumber}:${chunkIndex}`,
                documentId: document.documentId,
                sourceFilename: document.sourceFilename,
                version: document.version,
                pageNumber: page.pageNumber,
                chunkIndex,
                text: chunkWords.join(' '),
                wordCount: chunkWords.length,
            });

            chunkIndex++;

            if (start + chunkSize >= words.length) {
                break;
            }
        }
    }

    return chunks;
  }
}