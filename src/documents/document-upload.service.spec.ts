import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from 'typeorm';
import { DocumentUploadService } from './document-upload.service.js';
import { DocumentUpload } from './document-upload.entity.js';

describe('DocumentUploadService', () => {
    const repository = {
        create: vi.fn(),
        save: vi.fn(),
        findOneBy: vi.fn(),
        update: vi.fn(),
        createQueryBuilder: vi.fn(),
    };

    const queryBuilder = {
        update: vi.fn(),
        set: vi.fn(),
        where: vi.fn(),
        andWhere: vi.fn(),
        execute: vi.fn(),
    };    

    let service: DocumentUploadService;

    const input = {
        documentId: 'POL-001',
        version: '1.0',
        objectKey: 'POL-001/1.0/test.pdf',
        contentType: 'application/pdf',
    };

    beforeEach(() => {
        vi.resetAllMocks();

        repository.createQueryBuilder.mockReturnValue(queryBuilder);

        queryBuilder.update.mockReturnValue(queryBuilder);
        queryBuilder.set.mockReturnValue(queryBuilder);
        queryBuilder.where.mockReturnValue(queryBuilder);
        queryBuilder.andWhere.mockReturnValue(queryBuilder);        

        service = new DocumentUploadService(
            repository as unknown as Repository<DocumentUpload>,
        );
    });

    it('creates and persists a pending upload record', async () => {
        const entity = {
            ...input,
            status: 'pending_upload',
            errorMessage: null,
        };

        const saved = {
            ...entity,
            uploadId: 'test-upload-id',
        };

        repository.create.mockReturnValue(entity);
        repository.save.mockResolvedValue(saved);

        const result = await service.create(input);

        expect(repository.create).toHaveBeenCalledWith(entity);
        expect(repository.save).toHaveBeenCalledWith(entity);
        expect(result).toEqual(saved);
    });

    it('propagates persistence errors', async () => {
        const entity = {
            ...input,
            status: 'pending_upload',
            errorMessage: null,
        };

        repository.create.mockReturnValue(entity);
        repository.save.mockRejectedValueOnce(new Error('Persistence Error')); 

        await expect(service.create(input)).rejects.toThrow('Persistence Error');

        expect(repository.create).toHaveBeenCalledWith(entity);
        expect(repository.save).toHaveBeenCalledWith(entity);        
    });

    it('finds an upload by its object key', async () => {
        const saved = {
            ...input,
            status: 'pending_upload',
            errorMessage: null,
            uploadId: 'test-upload-id',
        };

        repository.findOneBy.mockResolvedValue(saved);

        const result = await service.findByObjectKey(input.objectKey);

        expect(repository.findOneBy).toHaveBeenCalledWith({
            objectKey: input.objectKey,
        });

        expect(result).toEqual(saved);
    });

    it('returns null when no matching upload exists', async () => {
        repository.findOneBy.mockResolvedValue(null);

        const result = await service.findByObjectKey('1234');

        expect(repository.findOneBy).toHaveBeenCalledWith({
            objectKey: '1234',
        });

        expect(result).toBeNull();
    });

    it('atomically claims an available upload for processing', async () => {
        queryBuilder.execute.mockResolvedValue({
            affected: 1,
        });

        const token = await service.claimForProcessing(
            'test-upload-id',
        );

        expect(token).toEqual(expect.any(String));

        expect(queryBuilder.update)
            .toHaveBeenCalledWith(DocumentUpload);

        expect(queryBuilder.set).toHaveBeenCalledWith({
            status: 'processing',
            processingToken: token,
            processingExpiresAt: expect.any(Date),
            errorMessage: null,
        });

        expect(queryBuilder.where).toHaveBeenCalledWith(
            '"uploadId" = :uploadId',
            {
                uploadId: 'test-upload-id',
            },
        );

        expect(queryBuilder.andWhere).toHaveBeenCalledWith(
            expect.stringContaining('"processingExpiresAt" <= NOW()'),
            {
                availableStatuses: [
                    'pending_upload',
                    'queued',
                ],
                processingStatus: 'processing',
            },
        );

        expect(queryBuilder.execute)
            .toHaveBeenCalledTimes(1);
    });    

    it('marks an upload completed when the processing token matches', async () => {
        repository.update.mockResolvedValue({
            affected: 1,
        });

        const result = await service.markCompleted(
            'test-upload-id',
            'test-token',
        );

        expect(result).toBe(true);

        expect(repository.update).toHaveBeenCalledWith(
            {
                uploadId: 'test-upload-id',
                processingToken: 'test-token',
                status: 'processing',
            },
            {
                status: 'completed',
                processingToken: null,
                processingExpiresAt: null,
                errorMessage: null,
            },
        );
    });    

    it('returns null when a processing claim is rejected', async () => {
        queryBuilder.execute.mockResolvedValue({
            affected: 0,
        });

        const token = await service.claimForProcessing(
            'test-upload-id',
        );

        expect(token).toBeNull();
    });

    it('returns false when completion ownership is lost', async () => {
        repository.update.mockResolvedValue({
            affected: 0,
        });

        const result = await service.markCompleted(
            'test-upload-id',
            'test-token',
        );

        expect(result).toBe(false);
        expect(repository.update).toHaveBeenCalledWith(
            {
                uploadId: 'test-upload-id',
                processingToken: 'test-token',
                status: 'processing',
            },
            expect.any(Object),
        );        
    });

    it('releases an upload for retry', async () => {
        repository.update.mockResolvedValue({
            affected: 1,
        });

        const result = await service.releaseForRetry(
            'test-upload-id',
            'test-token',
            'error'
        );

        expect(result).toBe(true);
        expect(repository.update).toHaveBeenCalledWith(
            {
                uploadId: 'test-upload-id',
                processingToken: 'test-token',
                status: 'processing',
            },
            {
                status: 'queued',
                processingToken: null,
                processingExpiresAt: null,
                errorMessage: 'error',
            },
        );        
    });

    it('returns false when retry ownership is lost', async () => {
        repository.update.mockResolvedValue({
            affected: 0,
        });

        const result = await service.releaseForRetry(
            'test-upload-id',
            'test-token',
            'error'
        );

        expect(result).toBe(false);
        expect(repository.update).toHaveBeenCalledWith(
            {
                uploadId: 'test-upload-id',
                processingToken: 'test-token',
                status: 'processing',
            },
            expect.any(Object),
        );        
    });

    it('marks an upload as permanently failed', async () => {
        repository.update.mockResolvedValue({
            affected: 1,
        });

        const result = await service.markFailed(
            'test-upload-id',
            'test-token',
            'error'
        );

        expect(result).toBe(true);
        expect(repository.update).toHaveBeenCalledWith(
            {
                uploadId: 'test-upload-id',
                processingToken: 'test-token',
                status: 'processing',
            },
            {
                status: 'failed',
                processingToken: null,
                processingExpiresAt: null,
                errorMessage: 'error',
            },
        );        
    });

    it('returns false when failure ownership is lost', async () => {
        repository.update.mockResolvedValue({
            affected: 0,
        });

        const result = await service.markFailed(
            'test-upload-id',
            'test-token',
            'error'
        );

        expect(result).toBe(false);
        expect(repository.update).toHaveBeenCalledWith(
            {
                uploadId: 'test-upload-id',
                processingToken: 'test-token',
                status: 'processing',
            },
            expect.any(Object),
        );        
    });    
});