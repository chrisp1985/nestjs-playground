import { describe, expect, it } from 'vitest';
import { persistedTransferAnalysisCriteria } from './transfer-analysis.run.js';
import { validateTransferAnalysisRequest } from './transfer-analysis.validation.js';

describe('persistedTransferAnalysisCriteria', () => {
  const stored = {
    clubId: 'c_1',
    season: '2026/2027',
    leagueId: null,
    recruitmentLeagueIds: null,
    recommendationCount: 2,
    positions: null,
  };
  const read = (request: unknown) =>
    persistedTransferAnalysisCriteria({ subjectId: 'c_1', request });

  it('reads criteria stored before recruitment policies existed unchanged', () => {
    expect(read(stored)).toStrictEqual(stored);
  });

  it('restores a policy exactly as it was submitted and stored', () => {
    const criteria = validateTransferAnalysisRequest({
      ...stored,
      recruitmentPolicy: { excludedSellingClubIds: ['c_2', 'c_2'] },
    });

    expect(read(JSON.parse(JSON.stringify(criteria)))).toStrictEqual(criteria);
    expect(criteria.recruitmentPolicy).toEqual({
      maxFeePerPlayerGbp: null,
      excludedSellingClubIds: ['c_2'],
    });
  });

  it('rejects an invalid stored policy', () => {
    expect(() =>
      read({ ...stored, recruitmentPolicy: { maxFeePerPlayerGbp: -1 } }),
    ).toThrow('request.recruitmentPolicy.maxFeePerPlayerGbp');
  });
});
