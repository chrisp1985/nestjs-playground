import { describe, it, expect, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3StorageService } from './s3-storage.service.js';
import { Test, TestingModule } from '@nestjs/testing';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(),
}));

describe('S3StorageService', () => {
    const config = new ConfigService({
        AWS_REGION: 'eu-west-2',
        S3_DOCUMENTS_BUCKET: 'test-bucket',
        S3_PRESIGNED_URL_EXPIRY_SECONDS: '300',
    });

    let service: S3StorageService;

    beforeEach(async () => {
        vi.resetAllMocks();
        const module: TestingModule = await Test.createTestingModule({
            providers: [ 
                S3StorageService,
                {
                    provide: ConfigService,
                    useValue: config,
                },
             ],
        }).compile();

        service = module.get<S3StorageService>(S3StorageService);

    });    

    it('generates a presigned upload URL', async () => {
        vi.mocked(getSignedUrl).mockResolvedValue(
            'https://example.com/upload',
        );

        expect(
            await service.generateUploadUrl(
                'trial-file.pdf',
                'application/pdf',
            ),
        ).toBe('https://example.com/upload');
    });

    it('passes the configured expiry to the presigner', async () => {
        vi.mocked(getSignedUrl).mockResolvedValue(
            'https://example.com/upload',
        );

        await service.generateUploadUrl(
            'trial-file.pdf',
            'application/pdf',
        );

        expect(getSignedUrl).toHaveBeenCalledWith(
            expect.any(S3Client),
            expect.any(PutObjectCommand),
            { expiresIn: 300 },
        );
    });

    it('propagates errors from the presigner', async () => {
        const error = new Error('S3 presigning failed');       
        
        vi.mocked(getSignedUrl).mockRejectedValueOnce(error);     

        await expect(
             service.generateUploadUrl(
                'trial-file.pdf',
                'application/pdf',
            ),
        ).rejects.toThrow(error);        
    });
});