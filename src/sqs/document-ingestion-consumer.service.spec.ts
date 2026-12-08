import {
    beforeEach,
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { ConfigService } from '@nestjs/config';
import {
    SQSClient,
    DeleteMessageCommand,
    type Message,
} from '@aws-sdk/client-sqs';
import {
    DocumentIngestionConsumerService,
} from './document-ingestion-consumer.service.js';
import {
    DocumentIngestionWorkerService,
} from '../documents/document-ingestion-worker.service.js';

describe('DocumentIngestionConsumerService', () => {
    const queueUrl = 'https://example.com/document-queue';

    const config = new ConfigService({
        DOCUMENT_INGESTION_QUEUE_URL: queueUrl,
        AWS_REGION: 'eu-west-2',
    });

    const worker = {
        process: vi.fn(),
    };

    const record = {
        eventSource: 'aws:s3',
        eventName: 'ObjectCreated:Put',
        s3: {
            bucket: {
                name: 'test-bucket',
            },
            object: {
                key: 'POL-001/1.0/test.pdf',
                size: 188833,
                versionId: 'test-version-id',
            },
        },
    };

    const message: Message = {
        MessageId: 'message-123',
        ReceiptHandle: 'receipt-123',
        Body: JSON.stringify({
            Records: [record],
        }),
    };

    let consumer: DocumentIngestionConsumerService;

    beforeEach(() => {
        vi.resetAllMocks();

        worker.process.mockResolvedValue(undefined);

        vi.spyOn(SQSClient.prototype, 'send')
            .mockImplementation(async () => ({
                $metadata: {},
            }));

        consumer = new DocumentIngestionConsumerService(
            config,
            worker as unknown as DocumentIngestionWorkerService,
        );
    });

    afterEach(async () => {
        await consumer.onApplicationShutdown();
        vi.restoreAllMocks();
    });

    it('acknowledges a successfully processed document', async () => {
        await consumer['processMessage'](message);

        expect(worker.process).toHaveBeenCalledWith({
            bucket: 'test-bucket',
            objectKey: 'POL-001/1.0/test.pdf',
            size: 188833,
            versionId: 'test-version-id',
        });

        expect(SQSClient.prototype.send)
            .toHaveBeenCalledTimes(1);

        expect(SQSClient.prototype.send)
            .toHaveBeenCalledWith(
                expect.any(DeleteMessageCommand),
            );

        const command = vi.mocked(
            SQSClient.prototype.send,
        ).mock.calls[0][0] as DeleteMessageCommand;

        expect(command.input).toEqual({
            QueueUrl: queueUrl,
            ReceiptHandle: 'receipt-123',
        });
    });

    it('does not acknowledge a failed document', async () => {
        worker.process.mockRejectedValueOnce(
            new Error('Document processing failed.'),
        );

        await expect(
            consumer['processMessage'](message),
        ).rejects.toThrow('Document processing failed.');

        expect(worker.process).toHaveBeenCalledTimes(1);

        expect(SQSClient.prototype.send)
            .not.toHaveBeenCalled();
    });

    it('acknowledges an S3 test event without processing documents', async () => {
        const testMessage = {
            ...message,
            Body: JSON.stringify({
                Event: 's3:TestEvent',
            }),
        };

        await consumer['processMessage'](testMessage);        
        expect(worker.process).not.toHaveBeenCalled();

        expect(SQSClient.prototype.send)
            .toHaveBeenCalledTimes(1);

        expect(SQSClient.prototype.send)
            .toHaveBeenCalledWith(
                expect.any(DeleteMessageCommand),
            );
    });

    it('rejects an invalid SQS message without acknowledgement', async () => {
        const invalidMessage = {
            ...message,
            ReceiptHandle: undefined,
        };       
        await expect(consumer['processMessage'](invalidMessage)).rejects.toThrow('Invalid SQS message.');
        expect(worker.process).not.toHaveBeenCalled();
        expect(SQSClient.prototype.send).not.toHaveBeenCalled();
    });

    it('processes multiple S3 event records before acknowledging the message', async () => {
        const secondRecord = {
            ...record,
            s3: {
                ...record.s3,
                object: {
                    ...record.s3.object,
                    key: 'POL-002/1.0/test.pdf',
                },
            },
        };

        const multiRecordMessage = {
            ...message,
            Body: JSON.stringify({
                Records: [record, secondRecord],
            }),
        };

        await consumer['processMessage'](multiRecordMessage);

        expect(
            worker.process.mock.invocationCallOrder[1],
        ).toBeLessThan(
            vi.mocked(SQSClient.prototype.send)
                .mock.invocationCallOrder[0],
        );        

        expect(worker.process).toHaveBeenCalledTimes(2);

        expect(worker.process).toHaveBeenNthCalledWith(
            1,
            {
                bucket: 'test-bucket',
                objectKey: 'POL-001/1.0/test.pdf',
                size: 188833,
                versionId: 'test-version-id',
            },
        );

        expect(worker.process).toHaveBeenNthCalledWith(
            2,
            {
                bucket: 'test-bucket',
                objectKey: 'POL-002/1.0/test.pdf',
                size: 188833,
                versionId: 'test-version-id',
            },
        );

        expect(SQSClient.prototype.send)
            .toHaveBeenCalledTimes(1);

        expect(SQSClient.prototype.send)
            .toHaveBeenCalledWith(
                expect.any(DeleteMessageCommand),
            );        
    });   
});