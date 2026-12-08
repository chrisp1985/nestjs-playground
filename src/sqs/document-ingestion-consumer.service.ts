import {
    Injectable,
    Logger,
    OnApplicationBootstrap,
    OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    SQSClient,
    ReceiveMessageCommand,
    DeleteMessageCommand,
    Message,
} from '@aws-sdk/client-sqs';
import {
    parseDocumentIngestionEvents,
} from '../documents/document-ingestion-event.parser.js';
import {
    DocumentIngestionWorkerService,
} from '../documents/document-ingestion-worker.service.js';

@Injectable()
export class DocumentIngestionConsumerService
    implements OnApplicationBootstrap, OnApplicationShutdown
{
    private readonly logger = new Logger(
        DocumentIngestionConsumerService.name,
    );

    private readonly client: SQSClient;
    private readonly queueUrl: string;

    private readonly abortController = new AbortController();
    private pollingTask?: Promise<void>;
    private running = false;

    constructor(
        config: ConfigService,
        private readonly worker: DocumentIngestionWorkerService,
    ) {
        this.queueUrl = config.getOrThrow<string>(
            'DOCUMENT_INGESTION_QUEUE_URL',
        );

        this.client = new SQSClient({
            region: config.getOrThrow<string>('AWS_REGION'),
        });
    }

    onApplicationBootstrap(): void {
        this.running = true;
        this.pollingTask = this.pollMessages();
    }

    async onApplicationShutdown(): Promise<void> {
        this.running = false;
        this.abortController.abort();

        await this.pollingTask;
        this.client.destroy();
    }

    private async pollMessages(): Promise<void> {
        while (this.running) {
            try {
                const response = await this.client.send(
                    new ReceiveMessageCommand({
                        QueueUrl: this.queueUrl,
                        MaxNumberOfMessages: 1,
                        WaitTimeSeconds: 20,
                    }),
                    {
                        abortSignal: this.abortController.signal,
                    },
                );

                if (!this.running) break;

                for (const message of response.Messages ?? []) {
                    try {
                        await this.processMessage(message);
                    } catch (error) {
                        this.logger.error(
                            `Document ingestion failed. MessageID: ${message.MessageId}`,
                            error instanceof Error
                                ? error.stack
                                : String(error),
                        );
                    }
                }
            } catch (error) {
                if (!this.running) break;

                this.logger.error(
                    'Document ingestion polling failed.',
                    error instanceof Error
                        ? error.stack
                        : String(error),
                );

                await new Promise(
                    (resolve) => setTimeout(resolve, 1000),
                );
            }
        }
    }

    private async processMessage(
        message: Message,
    ): Promise<void> {
        if (!message.Body || !message.ReceiptHandle) {
            throw new Error('Invalid SQS message.');
        }

        const events = parseDocumentIngestionEvents(
            message.Body,
        );

        for (const event of events) {
            this.logger.log(
                `Processing document ${event.objectKey}`,
            );

            await this.worker.process(event);
        }

        await this.client.send(
            new DeleteMessageCommand({
                QueueUrl: this.queueUrl,
                ReceiptHandle: message.ReceiptHandle,
            }),
        );

        this.logger.log(
            `Acknowledged document ingestion message ${message.MessageId}`,
        );
    }
}