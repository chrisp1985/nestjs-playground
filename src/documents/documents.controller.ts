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

const MAX_FILE_SIZE = 5 * 1024 * 1024;

@ApiTags('documents')
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly processing: DocumentProcessingService,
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
}