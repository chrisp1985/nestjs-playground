import {
    Injectable,
    Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SQSClient } from '@aws-sdk/client-sqs';

@Injectable()
export class DocumentIngestionConsumerService {
    private readonly logger = new Logger(
        DocumentIngestionConsumerService.name,
    );

    private readonly client: SQSClient;
    private readonly queueUrl: string;

    constructor(config: ConfigService) {
        this.queueUrl = config.getOrThrow<string>(
            'DOCUMENT_INGESTION_QUEUE_URL',
        );

        this.client = new SQSClient({
            region: config.getOrThrow<string>('AWS_REGION'),
        });
    }
}