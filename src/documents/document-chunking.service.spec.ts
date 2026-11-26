import { describe, it, expect } from 'vitest';
import { DocumentChunkingService } from './document-chunking.service.js';
import type { IngestedDocument } from './types/ingested-document.type.js';

describe('DocumentChunkingService', () => {
  const service = new DocumentChunkingService();

  const document: IngestedDocument = {
    documentId: 'POL-001',
    sourceFilename: 'promotion-policy-test.pdf',
    version: '1.0',
    ingestedAt: '2026-11-26T12:00:00Z',
    pages: [
      {
        pageNumber: 1,
        text: 'one two three four five six seven eight nine ten',
      },
    ],
  };

  it('creates chunks with the configured overlap', () => {
    const chunks = service.chunk(document, { chunkSize: 4, overlap: 1 });
    expect(chunks).toHaveLength(3);

    expect(chunks[0].text).toEqual('one two three four');
    expect(chunks[1].text).toEqual('four five six seven');
    expect(chunks[2].text).toEqual('seven eight nine ten');

    chunks.forEach(chunk => expect(chunk.wordCount).toEqual(4));
  });

  it('preserves document metadata in each chunk', () => {
    const chunks = service.chunk(document, { chunkSize: 4, overlap: 1 });
    expect(chunks[0].chunkId).toEqual('POL-001:1.0:1:0');
    expect(chunks[0].documentId).toEqual('POL-001');
    expect(chunks[0].sourceFilename).toEqual('promotion-policy-test.pdf');
    expect(chunks[0].version).toEqual('1.0');
    expect(chunks[0].pageNumber).toEqual(1);
    expect(chunks[0].chunkIndex).toEqual(0);

    expect(chunks[1].chunkIndex).toEqual(1);
  });  

  it('throws an error when overlap equals chunk size', () => {
    expect(() => {
        service.chunk(document, { chunkSize: 4, overlap: 4 });
    }).toThrow();
  });

  it('returns zero chunks when empty page', () => {
    const emptyPageDocument: IngestedDocument = {
      ...document,
        pages: [
        {
            pageNumber: 1,
            text: '',
        },
        ]
    };
    const chunks = service.chunk(emptyPageDocument, { chunkSize: 4, overlap: 1 });  
    expect(chunks).toHaveLength(0); 
  });

  it('returns one chunk when document shorter than chunk size', () => {
    const chunks = service.chunk(document, { chunkSize: 15, overlap: 1 });   
    expect(chunks).toHaveLength(1);   
  });

  it('produces identical chunks when repeated processing of the same document', () => {
    const options = { chunkSize: 4, overlap: 1 };
    
    const chunksOne = service.chunk(document, options);
    const chunksTwo = service.chunk(document, options);

    expect(chunksOne).toEqual(chunksTwo);
  });    
});