import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from 'typeorm';
import { DocumentUploadService } from './document-upload.service.js';
import { DocumentUpload } from './document-upload.entity.js';
import { log } from 'console';

describe('DocumentUploadService', () => {
    const repository = {
        create: vi.fn(),
        save: vi.fn(),
        findOneBy: vi.fn(),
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
});