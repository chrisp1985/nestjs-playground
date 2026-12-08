import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DocumentUpload } from './document-upload.entity.js';
import type {
  CreateDocumentUpload,
} from './types/create-document-upload.type.js';
import { randomUUID } from 'node:crypto';

const PROCESSING_LEASE_MS = 4 * 60 * 1000;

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

  async claimForProcessing(
      uploadId: string,
  ): Promise<string | null> {
      const processingToken = randomUUID();

      const processingExpiresAt = new Date(
          Date.now() + PROCESSING_LEASE_MS,
      );

      const result = await this.repository
          .createQueryBuilder()
          .update(DocumentUpload)
          .set({
              status: 'processing',
              processingToken,
              processingExpiresAt,
              errorMessage: null,
          })
          .where('"uploadId" = :uploadId', {
              uploadId,
          })
          .andWhere(
              `(
                  status IN (:...availableStatuses)
                  OR (
                      status = :processingStatus
                      AND "processingExpiresAt" <= NOW()
                  )
              )`,
              {
                  availableStatuses: [
                      'pending_upload',
                      'queued',
                  ],
                  processingStatus: 'processing',
              },
          )
          .execute();

      return result.affected === 1
          ? processingToken
          : null;
  }  

  async markCompleted(
      uploadId: string,
      processingToken: string,
  ): Promise<boolean> {
      const result = await this.repository.update(
          {
              uploadId,
              processingToken,
              status: 'processing',
          },
          {
              status: 'completed',
              processingToken: null,
              processingExpiresAt: null,
              errorMessage: null,
          },
      );

      return result.affected === 1;
  }  

  async releaseForRetry(
      uploadId: string,
      processingToken: string,
      errorMessage: string,
  ): Promise<boolean> {
      const result = await this.repository.update(
          {
              uploadId,
              processingToken,
              status: 'processing',
          },
          {
              status: 'queued',
              processingToken: null,
              processingExpiresAt: null,
              errorMessage,
          },
      );

      return result.affected === 1;
  }  

  async markFailed(
      uploadId: string,
      processingToken: string,
      errorMessage: string,
  ): Promise<boolean> {
      const result = await this.repository.update(
          {
              uploadId,
              processingToken,
              status: 'processing',
          },
          {
              status: 'failed',
              processingToken: null,
              processingExpiresAt: null,
              errorMessage,
          },
      );

      return result.affected === 1;
  }  
}