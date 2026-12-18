import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentExecutionSubmissionService } from '../../agent/runs/agent-execution-submission.service.js';
import { TransferAnalysisSubmissionController } from './transfer-analysis-submission.controller.js';

describe('TransferAnalysisSubmissionController', () => {
  const submission = { submit: vi.fn() };
  let controller: TransferAnalysisSubmissionController;

  beforeEach(() => {
    vi.resetAllMocks();
    submission.submit.mockResolvedValue({ runId: 'run-1', status: 'queued' });
    controller = new TransferAnalysisSubmissionController(
      submission as unknown as AgentExecutionSubmissionService,
    );
  });

  it('submits the normalised criteria under the club id', async () => {
    await expect(
      controller.submit({
        clubId: 'c_home',
        season: '2026/2027',
        recruitmentLeagueIds: ['l_1', 'l_1', 'l_2'],
        recommendationCount: 3,
        positions: ['striker', 'goalkeeper'],
      }),
    ).resolves.toEqual({ runId: 'run-1', status: 'queued' });

    expect(submission.submit).toHaveBeenCalledWith(
      'football_transfer_analysis',
      'c_home',
      {
        clubId: 'c_home',
        season: '2026/2027',
        leagueId: null,
        recruitmentLeagueIds: ['l_1', 'l_2'],
        recommendationCount: 3,
        positions: ['goalkeeper', 'striker'],
      },
    );
  });

  it.each([
    ['no body', undefined],
    ['an array', []],
    ['a missing clubId', { season: '2026/2027', recommendationCount: 1 }],
    [
      'an out-of-range count',
      { clubId: 'c_home', season: '2026/2027', recommendationCount: 11 },
    ],
    [
      'an unknown field',
      {
        clubId: 'c_home',
        season: '2026/2027',
        recommendationCount: 1,
        maxFee: 10,
      },
    ],
    [
      'an unknown position',
      {
        clubId: 'c_home',
        season: '2026/2027',
        recommendationCount: 1,
        positions: ['libero'],
      },
    ],
  ])('rejects %s without submitting', async (_label, body) => {
    const error = await controller.submit(body).catch((caught) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toEqual({
      message: expect.arrayContaining([expect.any(String)]),
    });
    expect(submission.submit).not.toHaveBeenCalled();
  });
});
