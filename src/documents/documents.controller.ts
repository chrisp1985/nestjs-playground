import {
  Body,
  Controller,
  FileTypeValidator,
  ParseFilePipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { DocumentProcessingService } from './document-processing.service.js';
import { UploadDocumentDto } from './dto/upload-document.dto.js';
import type { DocumentProcessingResult } from './types/document-processing-result.type.js';
import { randomUUID } from 'node:crypto';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { RequestUploadUrlDto } from './dto/request-upload-url.dto.js';
import type { DocumentUploadUrl } from './types/document-upload-url.type.js';
import { DocumentUploadService } from './document-upload.service.js';

const MAX_FILE_SIZE = 5 * 1024 * 1024;

@ApiTags('documents')
@Controller('documents')
export class DocumentsController {
  constructor(
      private readonly processing: DocumentProcessingService,
      private readonly storage: S3StorageService,
      private readonly uploads: DocumentUploadService,
  ) {}

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_FILE_SIZE,
        files: 1,
        fields: 2,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'documentId', 'version'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
        documentId: {
          type: 'string',
          example: 'POL-001',
        },
        version: {
          type: 'string',
          example: '1.0',
        },
      },
    },
  })
  async upload(
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new FileTypeValidator({
            fileType: 'application/pdf',
          }),
        ],
      }),
    )
    file: Express.Multer.File,
    @Body() body: UploadDocumentDto,
  ): Promise<DocumentProcessingResult> {
    return this.processing.processBuffer(
      file.buffer,
      file.originalname,
      body.documentId,
      body.version,
    );
  }
  
  @Post('upload-url')
  async requestUploadUrl(
      @Body() body: RequestUploadUrlDto,
  ): Promise<DocumentUploadUrl> {
      const objectKey =
          `${body.documentId}/${body.version}/${randomUUID()}.pdf`;

      const uploadUrl = await this.storage.generateUploadUrl(
          objectKey,
          body.contentType,
      );

      const upload = await this.uploads.create({
          documentId: body.documentId,
          version: body.version,
          objectKey,
          contentType: body.contentType,
      });

      return {
          uploadId: upload.uploadId,
          objectKey,
          uploadUrl,
      };
  }
}