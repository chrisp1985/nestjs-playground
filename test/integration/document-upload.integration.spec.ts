import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Test } from '@nestjs/testing';
import {
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import request from 'supertest';
import { resolve } from 'node:path';
import { DocumentsController } from '../../src/documents/documents.controller.js';
import { DocumentProcessingService } from '../../src/documents/document-processing.service.js';

describe('Document upload integration', () => {
  let app: INestApplication;

  const processing = {
    processBuffer: vi.fn(),
  };

  const pdfPath = resolve(
    'documents/policies/promotion-policy.pdf',
  );

  const processingResult = {
    documentId: 'POL-001',
    version: '1.0',
    sourceFilename: 'promotion-policy.pdf',
    pageCount: 1,
    chunkCount: 3,
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    processing.processBuffer.mockResolvedValue(
      processingResult,
    );

    const module = await Test.createTestingModule({
      controllers: [DocumentsController],
      providers: [
        {
          provide: DocumentProcessingService,
          useValue: processing,
        },
      ],
    }).compile();

    app = module.createNestApplication();

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('accepts a valid PDF upload', async () => {
    const response = await request(app.getHttpServer())
      .post('/documents')
      .field('documentId', 'POL-001')
      .field('version', '1.0')
      .attach('file', pdfPath)
      .expect(201);

    expect(response.body).toEqual(processingResult);

    expect(processing.processBuffer)
      .toHaveBeenCalledTimes(1);

    expect(processing.processBuffer)
      .toHaveBeenCalledWith(
        expect.any(Buffer),
        'promotion-policy.pdf',
        'POL-001',
        '1.0',
      );
  });

    it('rejects a request when no file is supplied', async () => {
    const response = await request(app.getHttpServer())
      .post('/documents')
      .field('documentId', 'POL-001')
      .field('version', '1.0')
      .expect(400); 
    expect(response.body).toEqual({
        error: "Bad Request",
        message: "File is required",
        statusCode: 400,
    });

    expect(processing.processBuffer).not.toHaveBeenCalled(); 
    });

    it('rejects a file that does not contain valid PDF content', async () => {
    const invalidFile = Buffer.from('This is not a PDF document');     
    const response = await request(app.getHttpServer())
        .post('/documents')
        .field('documentId', 'POL-001')
        .field('version', '1.0')
        .attach('file', invalidFile, {
            filename: 'invalid.pdf',
            contentType: 'application/pdf',
        })
        .expect(400);
    expect(response.body).toEqual({
        error: "Bad Request",
        message: "Validation failed (current file type is application/pdf, expected type is application/pdf)",
        statusCode: 400,
    });

    expect(processing.processBuffer).not.toHaveBeenCalled();
    });

    it('rejects a request with an invalid document ID', async () => {
    const response = await request(app.getHttpServer())
        .post('/documents')
        .field('documentId', 'POL:001')
        .field('version', '1.0')
        .attach('file', pdfPath)
        .expect(400);

    expect(response.body).toEqual({
        error: 'Bad Request',
        message: [
        'documentId must match /^[A-Za-z0-9_-]+$/ regular expression',
        ],
        statusCode: 400,
    });

    expect(processing.processBuffer).not.toHaveBeenCalled();
    });

    it('rejects a file that exceeds the maximum upload size', async () => {
    const largeFile = Buffer.alloc(6 * 1024 * 1024);
    const response = await request(app.getHttpServer())
        .post('/documents')
        .field('documentId', 'POL-001')
        .field('version', '1.0')
        .attach('file', largeFile, {
            filename: 'large.pdf',
            contentType: 'application/pdf',
        })
        .expect(413);   
    expect(response.body).toEqual({
        error: "Payload Too Large",
        message: "File too large",
        statusCode: 413,
    });

    expect(processing.processBuffer).not.toHaveBeenCalled();
    });  
});