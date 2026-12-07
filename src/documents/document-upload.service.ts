import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DocumentUpload } from './document-upload.entity.js';
import type {
  CreateDocumentUpload,
} from './types/create-document-upload.type.js';

@Injectable()
export class DocumentUploadService {
  constructor(
    @InjectRepository(DocumentUpload)
    private readonly repository: Repository<DocumentUpload>,
  ) {}

  async create(
    input: CreateDocumentUpload,
  ): Promise<DocumentUpload> {
    const upload = this.repository.create({
      ...input,
      status: 'pending_upload',
      errorMessage: null,
    });

    return this.repository.save(upload);
  }

  async findByObjectKey(
    objectKey: string,
  ): Promise<DocumentUpload | null> {
    return this.repository.findOneBy({ objectKey });
  }
}