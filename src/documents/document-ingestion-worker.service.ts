import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { basename } from 'node:path/posix';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { DocumentUploadService } from './document-upload.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import type {
    DocumentIngestionEvent,
} from './types/document-ingestion-event.type.js';

const MAX_DOCUMENT_SIZE = 5 * 1024 * 1024;

@Injectable()
export class DocumentIngestionWorkerService {
    private readonly bucket: string;

    constructor(
        config: ConfigService,
        private readonly uploads: DocumentUploadService,
        private readonly storage: S3StorageService,
        private readonly processing: DocumentProcessingService,
    ) {
        this.bucket = config.getOrThrow<string>(
            'S3_DOCUMENTS_BUCKET',
        );
    }

    async process(event: DocumentIngestionEvent): Promise<void> {
        if (event.bucket !== this.bucket) {
            throw new Error('Unexpected S3 bucket.');
        }

        const upload = await this.uploads.findByObjectKey(
            event.objectKey,
        );

        if (!upload) {
            throw new Error('Document upload record not found.');
        }

        if (
            upload.status === 'completed' ||
            upload.status === 'failed'
        ) {
            return;
        }

        const token = await this.uploads.claimForProcessing(
            upload.uploadId,
        );

        if (!token) {
            throw new Error('Document processing claim unavailable.');
        }

        try {
            if (
                event.size === 0 ||
                event.size > MAX_DOCUMENT_SIZE
            ) {
                const failed = await this.uploads.markFailed(
                    upload.uploadId,
                    token,
                    'Invalid document size.',
                );

                if (!failed) {
                    throw new Error('Processing ownership lost.');
                }

                return;
            }

            const buffer = await this.storage.downloadObject(
                event.objectKey,
                event.versionId,
            );

            await this.processing.processBuffer(
                buffer,
                basename(event.objectKey),
                upload.documentId,
                upload.version,
            );

            const completed = await this.uploads.markCompleted(
                upload.uploadId,
                token,
            );

            if (!completed) {
                throw new Error('Processing ownership lost.');
            }
        } catch (error) {
            const errorMessage = error instanceof Error
                ? error.message
                : String(error);

            await this.uploads.releaseForRetry(
                upload.uploadId,
                token,
                errorMessage,
            );

            throw error;
        }
    }
}