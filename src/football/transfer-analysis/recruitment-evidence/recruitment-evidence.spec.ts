import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  availabilityReport,
  completedTransfer,
  dateOfBirth,
  feeEstimate,
  METHODOLOGY,
  reputation,
  rivalry,
} from '../../../../test/support/recruitment-evidence.fixtures.js';
import { ConfiguredRecruitmentEvidenceSource } from './configured-recruitment-evidence.source.js';
import {
  InvalidRecruitmentEvidenceError,
  parseRecruitmentEvidenceFile,
} from './recruitment-evidence.file.js';
import { RecruitmentEvidenceService } from './recruitment-evidence.service.js';
import { noRecruitmentEvidence } from './recruitment-evidence.types.js';

const { methodology: _methodology, ...score } = reputation();
const fileScore = {
  ...score,
  methodologyId: METHODOLOGY.methodologyId,
  methodologyVersion: METHODOLOGY.version,
};

function file(overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1,
    feeEstimates: [feeEstimate()],
    rivalries: [rivalry()],
    reputationMethodologies: [METHODOLOGY],
    reputationAssessments: [fileScore],
    completedTransfers: [completedTransfer()],
    availabilityReports: [availabilityReport()],
    datesOfBirth: [dateOfBirth()],
    ...overrides,
  };
}

const parsed = {
  feeEstimates: [feeEstimate()],
  rivalries: [rivalry()],
  reputationAssessments: [reputation()],
  completedTransfers: [completedTransfer()],
  withheldTransfers: [],
  availabilityReports: [availabilityReport()],
  datesOfBirth: [dateOfBirth()],
};

describe('parseRecruitmentEvidenceFile', () => {
  it('reads every kind of record, resolving methodologies', () => {
    expect(parseRecruitmentEvidenceFile(file())).toEqual(parsed);
  });

  it('reads a file made before dates of birth could be recorded', () => {
    const { datesOfBirth: _none, ...older } = file();

    expect(parseRecruitmentEvidenceFile(older)).toEqual({
      ...parsed,
      datesOfBirth: [],
    });
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    [
      'an unattributed date of birth',
      { datesOfBirth: [dateOfBirth({ reference: '' })] },
      /reference must be a non-empty string/,
    ],
    [
      'an impossible date of birth',
      { datesOfBirth: [dateOfBirth({ dateOfBirth: '2003-02-29' })] },
      /dateOfBirth must be a date/,
    ],
    [
      'a date of birth with a mistyped year',
      { datesOfBirth: [dateOfBirth({ dateOfBirth: '2023-05-01' })] },
      /must give an age from 10 to 60/,
    ],
    [
      'an age in place of a date of birth',
      { datesOfBirth: [{ ...dateOfBirth(), dateOfBirth: 23 }] },
      /dateOfBirth must be a date/,
    ],
    ['another format', { formatVersion: 2 }, /formatVersion must be 1/],
    ['an unknown section', { budgets: [] }, /unsupported fields: budgets/],
    [
      'a missing section',
      { rivalries: undefined },
      /rivalries must be an array/,
    ],
    [
      'an undated record',
      { feeEstimates: [feeEstimate({ asOfDate: '' })] },
      /asOfDate must be a date/,
    ],
    [
      'an unattributed record',
      { rivalries: [rivalry({ source: ' ' })] },
      /source must be a non-empty string/,
    ],
    [
      'an overlong source',
      { rivalries: [rivalry({ source: 'x'.repeat(151) })] },
      /source must have at most 150/,
    ],
    [
      'a record that cannot be checked',
      { rivalries: [rivalry({ reference: '' })] },
      /reference must be a non-empty string/,
    ],
    [
      'a market valuation as a fee estimate',
      { feeEstimates: [{ ...feeEstimate(), basis: 'market_valuation' }] },
      /basis must be one of estimated_transfer_fee/,
    ],
    [
      'a missing fee',
      { feeEstimates: [{ ...feeEstimate(), minGbp: null }] },
      /minGbp must be an integer/,
    ],
    [
      'a reversed range',
      { feeEstimates: [feeEstimate({ minGbp: 20_000_000 })] },
      /minGbp must not exceed maxGbp/,
    ],
    [
      'a club that rivals itself',
      { rivalries: [rivalry({ clubIds: ['c_1', 'c_1'] })] },
      /two different clubs/,
    ],
    [
      'an undeclared methodology',
      { reputationMethodologies: [] },
      /must refer to a declared reputation methodology/,
    ],
    [
      'a score outside its scale',
      { reputationAssessments: [{ ...fileScore, score: 101 }] },
      /score must be a number from 0 to 100/,
    ],
    [
      'a transfer that is not completed yet',
      {
        completedTransfers: [
          completedTransfer({ completedDate: '2027-01-01' }),
        ],
      },
      /completedDate must not be after asOfDate/,
    ],
    [
      'a repeated record id',
      { feeEstimates: [feeEstimate(), feeEstimate()] },
      /recordId "fee-1" is used more than once/,
    ],
  ])('rejects %s', (_label, overrides, issue) => {
    expect(() => parseRecruitmentEvidenceFile(file(overrides))).toThrow(issue);
  });
});

describe('ConfiguredRecruitmentEvidenceSource', () => {
  const directories: string[] = [];
  const everything = {
    playerIds: ['p_1'],
    clubIds: ['c_target', 'c_seller'],
  };

  function written(content: string): string {
    const directory = mkdtempSync(join(tmpdir(), 'recruitment-evidence-'));

    directories.push(directory);
    writeFileSync(join(directory, 'evidence.json'), content);

    return join(directory, 'evidence.json');
  }

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true });
    }
  });

  it.each([undefined, '', ' '])(
    'holds nothing for the path %j',
    async (path) => {
      expect(
        await ConfiguredRecruitmentEvidenceSource.fromFile(path).findEvidence(
          everything,
        ),
      ).toEqual(noRecruitmentEvidence());
    },
  );

  it('loads a file, and returns only what was asked for', async () => {
    const source = ConfiguredRecruitmentEvidenceSource.fromFile(
      written(JSON.stringify(file())),
    );

    expect(await source.findEvidence(everything)).toEqual(parsed);
    // A rivalry needs both its clubs.
    expect(
      await source.findEvidence({ playerIds: ['p_2'], clubIds: ['c_seller'] }),
    ).toEqual({
      ...noRecruitmentEvidence(),
      reputationAssessments: [reputation()],
    });
  });

  it('refuses to start with a file that is missing, malformed or invalid', () => {
    for (const path of [
      join(tmpdir(), 'recruitment-evidence-that-does-not-exist.json'),
      written('{'),
      written('{}'),
    ]) {
      expect(() => ConfiguredRecruitmentEvidenceSource.fromFile(path)).toThrow(
        InvalidRecruitmentEvidenceError,
      );
    }
  });
});

describe('RecruitmentEvidenceService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('makes one deduplicated lookup and dates it in UTC', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T23:30:00-05:00') });

    const findEvidence = vi.fn(async () => parsed);
    const service = new RecruitmentEvidenceService({ findEvidence });

    expect(
      await service.gather({ playerIds: ['p_1', 'p_1'], clubIds: ['c', 'c'] }),
    ).toEqual({ status: 'found', assessedOn: '2026-12-02', records: parsed });
    expect(findEvidence.mock.calls).toEqual([
      [{ playerIds: ['p_1'], clubIds: ['c'] }],
    ]);
  });

  it('reports a failed lookup as such', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
    const service = new RecruitmentEvidenceService({
      findEvidence: async () => {
        throw new Error('unreachable');
      },
    });

    expect(
      await service.gather({ playerIds: ['p_1'], clubIds: [] }),
    ).toMatchObject({ status: 'failed', records: noRecruitmentEvidence() });
    expect(log).toHaveBeenCalledOnce();
  });
});

describe('the optional rivalry seed', () => {
  const seed = 'db/recruitment-evidence/rivalries.json';

  it('is a valid evidence file holding sourced rivalries only', async () => {
    const source = await ConfiguredRecruitmentEvidenceSource.fromFile(seed);
    const evidence = await source.findEvidence({
      playerIds: [],
      clubIds: ['t_1gkhxH', 't_4A7FfD'],
    });

    expect(evidence).toEqual({
      ...noRecruitmentEvidence(),
      rivalries: [
        {
          recordId: 'rivalry-arsenal-tottenham',
          source: 'Arsenal.com',
          reference:
            'https://www.arsenal.com/feature/20.-spurs-beaten-on-their-first-visit-abRgL0w1Vifg',
          asOfDate: '2017-06-01',
          clubIds: ['t_1gkhxH', 't_4A7FfD'],
        },
      ],
    });
  });
});
