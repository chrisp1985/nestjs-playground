import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentExecutionSubmissionService } from '../../agent/runs/agent-execution-submission.service.js';
import type { ObservedClubService } from '../clubs/observed-club.service.js';
import { TransferAnalysisSubmissionController } from './transfer-analysis-submission.controller.js';

describe('TransferAnalysisSubmissionController', () => {
  const submission = { submit: vi.fn() };
  const clubs = { unknownIds: vi.fn() };
  let controller: TransferAnalysisSubmissionController;

  beforeEach(() => {
    vi.resetAllMocks();
    submission.submit.mockResolvedValue({ runId: 'run-1', status: 'queued' });
    clubs.unknownIds.mockResolvedValue([]);
    controller = new TransferAnalysisSubmissionController(
      submission as unknown as AgentExecutionSubmissionService,
      clubs as unknown as ObservedClubService,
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

  const withPolicy = (recruitmentPolicy: unknown) => ({
    clubId: 'c_home',
    season: '2026/2027',
    recommendationCount: 1,
    recruitmentPolicy,
  });

  it('submits strict enforcement, and advisory as the default it is', async () => {
    await controller.submit(
      withPolicy({ maxFeePerPlayerGbp: 5, budgetEnforcement: 'strict' }),
    );
    await controller.submit(
      withPolicy({ maxFeePerPlayerGbp: 5, budgetEnforcement: 'advisory' }),
    );

    expect(
      submission.submit.mock.calls.map(([, , body]) => body.recruitmentPolicy),
    ).toEqual([
      {
        maxFeePerPlayerGbp: 5,
        excludedSellingClubIds: [],
        budgetEnforcement: 'strict',
      },
      { maxFeePerPlayerGbp: 5, excludedSellingClubIds: [] },
    ]);
  });

  it('rejects excluded clubs that are not in the catalogue, without queueing', async () => {
    clubs.unknownIds.mockResolvedValue(['c_typo']);

    const error = await controller
      .submit(withPolicy({ excludedSellingClubIds: ['c_1', 'c_typo'] }))
      .catch((caught) => caught);

    expect(clubs.unknownIds).toHaveBeenCalledWith(['c_1', 'c_typo']);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toEqual({
      message: [expect.stringMatching(/not in the local club data: c_typo$/)],
    });
    expect(submission.submit).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an unknown enforcement',
      withPolicy({ maxFeePerPlayerGbp: 5, budgetEnforcement: 'hard' }),
    ],
    [
      'strict without a maximum',
      withPolicy({
        excludedSellingClubIds: ['c_1'],
        budgetEnforcement: 'strict',
      }),
    ],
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
