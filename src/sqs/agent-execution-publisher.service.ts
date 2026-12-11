import {
    Injectable,
    OnModuleDestroy,
} from '@nestjs/common';

import { ConfigService } from '@nestjs/config';

import {
    SQSClient,
    SendMessageCommand,
} from '@aws-sdk/client-sqs';

import type {
    AgentExecutionMessage,
} from './messages/agent-execution.message.js';

@Injectable()
export class AgentExecutionPublisherService
    implements OnModuleDestroy
{
    private readonly client: SQSClient;
    private readonly queueUrl: string;

    constructor(config: ConfigService) {
        this.queueUrl = config.getOrThrow<string>(
            'AGENT_EXECUTION_QUEUE_URL',
        );

        this.client = new SQSClient({
            region: config.getOrThrow<string>(
                'AWS_REGION',
            ),
        });
    }

    async publish(
        message: AgentExecutionMessage,
    ): Promise<string> {
        const response = await this.client.send(
            new SendMessageCommand({
                QueueUrl: this.queueUrl,
                MessageBody: JSON.stringify(message),
            }),
        );

        if (!response.MessageId) {
            throw new Error(
                'SQS returned no message ID',
            );
        }

        return response.MessageId;
    }

    onModuleDestroy(): void {
        this.client.destroy();
    }
}