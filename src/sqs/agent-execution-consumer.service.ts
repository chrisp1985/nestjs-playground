import {
    Injectable,
    Logger,
    OnApplicationBootstrap,
    BeforeApplicationShutdown,
} from '@nestjs/common';

import { ConfigService } from '@nestjs/config';

import {
    SQSClient,
    ReceiveMessageCommand,
    DeleteMessageCommand,
    type Message,
} from '@aws-sdk/client-sqs';

import {
    AgentExecutionWorkerService,
} from '../agent/runs/agent-execution-worker.service.js';

@Injectable()
export class AgentExecutionConsumerService
    implements
        OnApplicationBootstrap,
        BeforeApplicationShutdown
{
    private readonly logger = new Logger(
        AgentExecutionConsumerService.name,
    );

    private readonly client: SQSClient;
    private readonly queueUrl: string;

    private readonly abortController =
        new AbortController();

    private pollingTask?: Promise<void>;
    private running = false;

    constructor(
        config: ConfigService,
        private readonly worker:
            AgentExecutionWorkerService,
    ) {
        this.queueUrl = config.getOrThrow<string>(
            'AGENT_EXECUTION_QUEUE_URL',
        );

        this.client = new SQSClient({
            region: config.getOrThrow<string>(
                'AWS_REGION',
            ),
        });
    }

    onApplicationBootstrap(): void {
        this.running = true;
        this.pollingTask = this.pollMessages();

        this.logger.log(
            'Agent execution consumer started',
        );
    }

    async beforeApplicationShutdown(): Promise<void> {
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
                        MessageSystemAttributeNames: [
                            'ApproximateReceiveCount',
                        ],
                    }),
                    {
                        abortSignal:
                            this.abortController.signal,
                    },
                );

                if (!this.running) break;

                for (const message of response.Messages ?? []) {
                    try {
                        await this.processMessage(message);
                    } catch (error: unknown) {
                        this.logger.error(
                            `Agent message failed: ${message.MessageId}`,
                            error instanceof Error
                                ? error.stack
                                : String(error),
                        );
                    }
                }
            } catch (error: unknown) {
                if (!this.running) break;

                this.logger.error(
                    'Agent execution polling failed',
                    error instanceof Error
                        ? error.stack
                        : String(error),
                );

                await new Promise(
                    resolve => setTimeout(resolve, 1000),
                );
            }
        }
    }

    private async processMessage(
        message: Message,
    ): Promise<void> {
        if (!message.Body || !message.ReceiptHandle) {
            throw new Error('Invalid SQS message');
        }

        const body: unknown = JSON.parse(message.Body);

        if (
            typeof body !== 'object' ||
            body === null ||
            !('runId' in body) ||
            typeof body.runId !== 'string'
        ) {
            throw new Error(
                'Invalid agent execution message',
            );
        }

        const runId = body.runId;

        const uuidPattern =
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        if (!uuidPattern.test(runId)) {
            throw new Error('Invalid agent run ID');
        }

        const receiveCount = Number(
            message.Attributes?.ApproximateReceiveCount,
        );

        if (
            !Number.isInteger(receiveCount) ||
            receiveCount < 1
        ) {
            throw new Error('Invalid SQS receive count');
        }

        await this.worker.process(
            runId,
            receiveCount,
        );

        await this.client.send(
            new DeleteMessageCommand({
                QueueUrl: this.queueUrl,
                ReceiptHandle: message.ReceiptHandle,
            }),
        );

        this.logger.log(
            `Acknowledged agent execution message ${message.MessageId}`,
        );
    }
}