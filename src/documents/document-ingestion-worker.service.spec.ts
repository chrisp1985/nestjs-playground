import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { DocumentIngestionWorkerService } from './document-ingestion-worker.service.js';
import { DocumentUploadService } from './document-upload.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { S3StorageService } from '../storage/s3-storage.service.js';

describe('DocumentIngestionWorkerService', () => {
    const config = new ConfigService({
        S3_DOCUMENTS_BUCKET: 'test-bucket',
    });

    const uploads = {
        findByObjectKey: vi.fn(),
        claimForProcessing: vi.fn(),
        markCompleted: vi.fn(),
        markFailed: vi.fn(),
        releaseForRetry: vi.fn(),
    };

    const storage = {
        downloadObject: vi.fn(),
    };

    const processing = {
        processBuffer: vi.fn(),
    };

    const event = {
        bucket: 'test-bucket',
        objectKey: 'POL-001/1.0/test.pdf',
        size: 188833,
        versionId: 'test-version-id',
    };

    const upload = {
        uploadId: 'test-upload-id',
        documentId: 'POL-001',
        version: '1.0',
        status: 'pending_upload',
    };

    const buffer = Buffer.from('Test PDF content');

    let service: DocumentIngestionWorkerService;

    beforeEach(() => {
        vi.resetAllMocks();

        uploads.findByObjectKey.mockResolvedValue(upload);
        uploads.claimForProcessing.mockResolvedValue('test-token');
        uploads.markCompleted.mockResolvedValue(true);
        uploads.markFailed.mockResolvedValue(true);
        uploads.releaseForRetry.mockResolvedValue(true);

        storage.downloadObject.mockResolvedValue(buffer);
        processing.processBuffer.mockResolvedValue({});

        service = new DocumentIngestionWorkerService(
            config,
            uploads as unknown as DocumentUploadService,
            storage as unknown as S3StorageService,
            processing as unknown as DocumentProcessingService,
        );
    });

    it('processes an uploaded document successfully', async () => {
        await service.process(event);

        expect(uploads.findByObjectKey)
            .toHaveBeenCalledWith(event.objectKey);

        expect(uploads.claimForProcessing)
            .toHaveBeenCalledWith('test-upload-id');

        expect(storage.downloadObject)
            .toHaveBeenCalledWith(
                event.objectKey,
                event.versionId,
            );

        expect(processing.processBuffer)
            .toHaveBeenCalledWith(
                buffer,
                'test.pdf',
                'POL-001',
                '1.0',
            );

        expect(uploads.markCompleted)
            .toHaveBeenCalledWith(
                'test-upload-id',
                'test-token',
            );

        expect(uploads.releaseForRetry)
            .not.toHaveBeenCalled();
    });

    it('rejects an unexpected S3 bucket', async () => {
        await expect(service.process({
            ...event,
            bucket: 'invalid-bucket',
        })).rejects.toThrow('Unexpected S3 bucket.');
        expect(uploads.findByObjectKey).not.toHaveBeenCalled();
    });

    it('rejects an event without a matching upload record', async () => {
        uploads.findByObjectKey.mockResolvedValueOnce(null);
        await expect(service.process(event)).rejects.toThrow('Document upload record not found.');
        expect(uploads.findByObjectKey)
            .toHaveBeenCalledWith(event.objectKey);
        expect(uploads.claimForProcessing).not.toHaveBeenCalled();
    });

    it('skips an already completed document', async () => {
        const completedUpload = {
            ...upload,
            status: 'completed',
        };
        uploads.findByObjectKey.mockResolvedValueOnce(completedUpload);

        await service.process(event);
        expect(uploads.claimForProcessing).not.toHaveBeenCalled();
        expect(storage.downloadObject).not.toHaveBeenCalled();
        expect(processing.processBuffer).not.toHaveBeenCalled();
        expect(uploads.markCompleted).not.toHaveBeenCalled();
        expect(uploads.releaseForRetry).not.toHaveBeenCalled();        
    });

    it('rejects processing when a claim is unavailable', async () => {
        uploads.claimForProcessing.mockResolvedValueOnce(null);
        await expect(service.process(event)).rejects.toThrow('Document processing claim unavailable.');
        expect(uploads.findByObjectKey)
            .toHaveBeenCalledWith(event.objectKey);
        expect(uploads.claimForProcessing)
            .toHaveBeenCalledWith('test-upload-id');        
        expect(storage.downloadObject).not.toHaveBeenCalled();
    });

    it('marks an oversized document as permanently failed', async () => {
        await service.process({ ...event, size: 6 * 1024 * 1024 });
        expect(uploads.markFailed)
            .toHaveBeenCalledWith(
                'test-upload-id',
                'test-token',
                'Invalid document size.'
            );        
        expect(storage.downloadObject).not.toHaveBeenCalled();
        expect(uploads.markCompleted).not.toHaveBeenCalled();
    });

    it('releases the processing claim when ingestion fails', async () => {
        processing.processBuffer.mockRejectedValueOnce(new Error('Ingestion Failed.'));
        await expect(service.process(event)).rejects.toThrow('Ingestion Failed.');
        expect(uploads.releaseForRetry).toHaveBeenCalledWith(                
            'test-upload-id',
            'test-token',
            'Ingestion Failed.',);
        expect(uploads.markCompleted).not.toHaveBeenCalled();
    });    
});