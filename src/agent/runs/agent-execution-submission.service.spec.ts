import { ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentExecutionSubmissionService } from './agent-execution-submission.service.js';
import type { AgentRunService } from './agent-run.service.js';
import type { AgentExecutionPublisherService } from '../../sqs/agent-execution-publisher.service.js';

describe('AgentExecutionSubmissionService', () => {
  const runId = '7d4c1a52-3f0e-4b8e-9a51-0d6f2b9f6a10';

  const runs = { create: vi.fn() };
  const publisher = { publish: vi.fn() };

  let service: AgentExecutionSubmissionService;

  beforeEach(() => {
    vi.resetAllMocks();

    runs.create.mockResolvedValue({ runId, status: 'queued' });
    publisher.publish.mockResolvedValue('message-id');

    service = new AgentExecutionSubmissionService(
      runs as unknown as AgentRunService,
      publisher as unknown as AgentExecutionPublisherService,
    );
  });

  it('creates a run without a request, as academy assessments do', async () => {
    await expect(
      service.submit('academy_promotion', 'ACA-001'),
    ).resolves.toEqual({ runId, status: 'queued' });

    expect(runs.create).toHaveBeenCalledWith(
      'academy_promotion',
      'ACA-001',
      undefined,
    );
  });

  it('persists the request with the run and queues the run ID only', async () => {
    const request = { clubId: 'c_home', season: '2026/2027' };

    await service.submit('football_transfer_analysis', 'c_home', request);

    expect(runs.create).toHaveBeenCalledWith(
      'football_transfer_analysis',
      'c_home',
      request,
    );
    expect(publisher.publish).toHaveBeenCalledWith({ runId });
    expect(runs.create.mock.invocationCallOrder[0]).toBeLessThan(
      publisher.publish.mock.invocationCallOrder[0],
    );
  });

  it('reports an unconfirmed publication with the run ID', async () => {
    publisher.publish.mockRejectedValue(new Error('SQS down'));

    await expect(
      service.submit('football_transfer_analysis', 'c_home', {}),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
