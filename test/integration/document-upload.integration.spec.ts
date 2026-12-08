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
import { S3StorageService } from '../../src/storage/s3-storage.service.js';
import { DocumentUploadService } from '../../src/documents/document-upload.service.js';

describe('Document upload integration', () => {
  let app: INestApplication;

  const processing = {
    processBuffer: vi.fn(),
  };

  const storageMock = {
      generateUploadUrl: vi.fn(),
  };  

  const uploads = {
      create: vi.fn(),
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
        {
          provide: S3StorageService,
          useValue: storageMock,
        },
        {
          provide: DocumentUploadService,
          useValue: uploads,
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
      await app?.close();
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

    it('returns a presigned upload URL for valid document metadata', async () => {
        const uploadUrl = 'https://example.com/upload';

        storageMock.generateUploadUrl.mockResolvedValue(uploadUrl);

        uploads.create.mockResolvedValue({
            uploadId: 'test-upload-id',
        });

        const response = await request(app.getHttpServer())
            .post('/documents/upload-url')
            .send({
                documentId: 'POL-001',
                version: '1.0',
                contentType: 'application/pdf',
            })
            .expect(201);

        expect(response.body.objectKey).toMatch(
            /^POL-001\/1\.0\/.+\.pdf$/,
        );

        expect(response.body.uploadId).toBe('test-upload-id');

        expect(uploads.create).toHaveBeenCalledWith({
            documentId: 'POL-001',
            version: '1.0',
            objectKey: response.body.objectKey,
            contentType: 'application/pdf',
        });

        expect(response.body.uploadUrl).toBe(uploadUrl);

        expect(storageMock.generateUploadUrl)
            .toHaveBeenCalledTimes(1);

        expect(storageMock.generateUploadUrl)
            .toHaveBeenCalledWith(
                response.body.objectKey,
                'application/pdf',
            );
    });

    it('rejects a presigned upload URL request with an invalid document ID', async () => {
        const uploadUrl = 'https://example.com/upload';

        const response = await request(app.getHttpServer())
          .post('/documents/upload-url')
          .send({
              documentId: '%^&-s,$33',
              version: '1.0',
              contentType: 'application/pdf',
          })
          .expect(400);
          expect(response.body).toEqual({
              message: [
                  'documentId must match /^[A-Za-z0-9_-]+$/ regular expression',
              ],
              error: 'Bad Request',
              statusCode: 400,
          });          
          expect(storageMock.generateUploadUrl).not.toHaveBeenCalled();          
    });

    it('rejects a presigned upload URL request with an invalid document version', async () => {
        const uploadUrl = 'https://example.com/upload';

        const response = await request(app.getHttpServer())
          .post('/documents/upload-url')
          .send({
                documentId: 'POL-001',
              version: '$%nm',
              contentType: 'application/pdf',
          })
          .expect(400);
          expect(storageMock.generateUploadUrl).not.toHaveBeenCalled();         
    });

    it('rejects a presigned upload URL request with an unsupported content type', async () => {
        const uploadUrl = 'https://example.com/upload';

        const response = await request(app.getHttpServer())
          .post('/documents/upload-url')
          .send({
              documentId: 'POL-001',
              version: '1.0',
              contentType: 'docx',
          })
          .expect(400);
          expect(response.body).toEqual({
              message: [
                  'contentType must be equal to application/pdf',
              ],
              error: 'Bad Request',
              statusCode: 400,
          }); 
          expect(storageMock.generateUploadUrl).not.toHaveBeenCalled();     
          expect(uploads.create).not.toHaveBeenCalled();             
    });    

  it('returns an error when upload persistence fails', async () => {
      storageMock.generateUploadUrl.mockResolvedValue(
          'https://example.com/upload',
      );

      uploads.create.mockRejectedValueOnce(
          new Error('Persistence Failed.'),
      );

      const response = await request(app.getHttpServer())
          .post('/documents/upload-url')
          .send({
              documentId: 'POL-001',
              version: '1.0',
              contentType: 'application/pdf',
          })
          .expect(500);

      expect(response.body).toEqual({
          message: 'Internal server error',
          statusCode: 500,
      });

      expect(storageMock.generateUploadUrl)
          .toHaveBeenCalledTimes(1);

      expect(uploads.create)
          .toHaveBeenCalledTimes(1);

      expect(response.body).not.toHaveProperty('uploadUrl');
      expect(uploads.create).toHaveBeenCalledTimes(1);

      expect(uploads.create).toHaveBeenCalledWith({
        documentId: 'POL-001',
        version: '1.0',
        objectKey: expect.stringMatching(
            /^POL-001\/1\.0\/.+\.pdf$/,
        ),
        contentType: 'application/pdf',
    });
  });

    it('does not persist an upload when URL generation fails', async () => {
      storageMock.generateUploadUrl.mockRejectedValueOnce(new Error('URL Generation Failure.'));

      const response = await request(app.getHttpServer())
        .post('/documents/upload-url')
        .send({
            documentId: 'POL-001',
            version: '1.0',
            contentType: 'application/pdf',
        })
        .expect(500);  
        expect(response.body).toEqual({
              message: 'Internal server error',
              statusCode: 500,
          });    
        expect(storageMock.generateUploadUrl)
            .toHaveBeenCalledTimes(1);

        expect(uploads.create)
            .not.toHaveBeenCalled();
        expect(uploads.create).not.toHaveBeenCalled();                      
    });    
});