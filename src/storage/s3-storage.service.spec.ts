import { describe, it, expect, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3StorageService } from './s3-storage.service.js';
import { Test, TestingModule } from '@nestjs/testing';
import {
    PutObjectCommand,
    GetObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(),
}));

describe('S3StorageService', () => {
    const config = new ConfigService({
        AWS_REGION: 'eu-west-2',
        S3_DOCUMENTS_BUCKET: 'test-bucket',
        S3_PRESIGNED_URL_EXPIRY_SECONDS: '300',
    });

    const sendMock = vi.spyOn(S3Client.prototype, 'send');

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

    it('downloads a document from S3', async () => {
        const content = Buffer.from('Test document content');

        const body = {
            transformToByteArray: vi.fn()
                .mockResolvedValue(new Uint8Array(content)),
        };

        sendMock.mockResolvedValue({
            Body: body,
            ContentLength: content.length,
        } as never);

        const result = await service.downloadObject(
            'POL-001/1.0/test.pdf',
            'test-version-id',
        );

        expect(result).toEqual(content);
        expect(Buffer.isBuffer(result)).toBe(true);

        expect(sendMock).toHaveBeenCalledTimes(1);

        const command = sendMock.mock.calls[0][0];

        expect(command).toBeInstanceOf(GetObjectCommand);

        expect(command.input).toEqual({
            Bucket: 'test-bucket',
            Key: 'POL-001/1.0/test.pdf',
            VersionId: 'test-version-id',
        });

        expect(body.transformToByteArray)
            .toHaveBeenCalledTimes(1);
    });    

    it('rejects an S3 response with a missing body', async () => {
        const content = Buffer.from('Test document content');

        const body = {
            transformToByteArray: vi.fn()
                .mockResolvedValue(new Uint8Array(content)),
        };

        sendMock.mockResolvedValue({
            ContentLength: content.length,
        } as never);

        await expect(service.downloadObject(
            'POL-001/1.0/test.pdf',
            'test-version-id',
        )).rejects.toThrow('S3 object body is missing.');        
    });

    it('rejects an oversized document before reading its contents', async () => {
        const body = Readable.from([Buffer.from('test')]);

        const destroyMock = vi.spyOn(body, 'destroy');
        const transformMock = vi.fn();

        Object.assign(body, {
            transformToByteArray: transformMock,
        });

        sendMock.mockResolvedValue({
            Body: body,
            ContentLength: 6 * 1024 * 1024,
        } as never);

        await expect(service.downloadObject(
            'POL-001/1.0/test.pdf',
            'test-version-id',
        )).rejects.toThrow('Invalid document size.');

        expect(destroyMock).toHaveBeenCalledTimes(1);
        expect(transformMock).not.toHaveBeenCalled();
    });

    it('rejects a document when the actual content exceeds the maximum size', async () => {
        const content = new Uint8Array(6 * 1024 * 1024);

        const body = {
            transformToByteArray: vi.fn()
                .mockResolvedValue(content),
        };

        sendMock.mockResolvedValue({
            Body: body,
            ContentLength: 1024,
        } as never);

        await expect(service.downloadObject(
            'POL-001/1.0/test.pdf',
            'test-version-id',
        )).rejects.toThrow('Document exceeds maximum size.');

        expect(sendMock).toHaveBeenCalledTimes(1);

        expect(body.transformToByteArray)
            .toHaveBeenCalledTimes(1);
    });

    it('propagates errors from S3', async () => {
        const error = new Error('Error from S3');

        sendMock.mockRejectedValueOnce(error);

        await expect(service.downloadObject(
            'POL-001/1.0/test.pdf',
            'test-version-id',
        )).rejects.toThrow(error);

        expect(sendMock).toHaveBeenCalledTimes(1);
    });
});