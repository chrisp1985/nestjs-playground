import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSESSED_ON,
  completedTransfer,
  dateOfBirth,
  rivalry,
} from '../../../../test/support/recruitment-evidence.fixtures.js';
import {
  citeTransfers,
  recentTransferFinding,
} from '../feasibility/transfer-feasibility.rules.js';
import {
  ageFinding,
  citeDatesOfBirth,
} from '../recruitment-preference/recruitment-preference.rules.js';
import {
  ApiFootballRecruitmentEvidenceSource,
  MAX_TRANSFERS_PER_PLAYER,
  usableTransfers,
} from './api-football-recruitment-evidence.source.js';
import { CombinedRecruitmentEvidenceSource } from './combined-recruitment-evidence.source.js';
import { ConfiguredRecruitmentEvidenceSource } from './configured-recruitment-evidence.source.js';
import { RecruitmentEvidenceService } from './recruitment-evidence.service.js';
import {
  noRecruitmentEvidence,
  type RecruitmentEvidenceRecords,
} from './recruitment-evidence.types.js';

const QUERY = { playerIds: ['p_1'], clubIds: ['c_target', 'c_seller'] };
const PROVIDER = { source: 'API-Football' };

const configured = (records: Partial<RecruitmentEvidenceRecords> = {}) =>
  new ConfiguredRecruitmentEvidenceSource({
    ...noRecruitmentEvidence(),
    ...records,
  });

describe('CombinedRecruitmentEvidenceSource', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('changes nothing about the configured evidence on its own', async () => {
    const file = configured({
      rivalries: [rivalry()],
      datesOfBirth: [dateOfBirth()],
    });

    expect(
      await new CombinedRecruitmentEvidenceSource([
        file,
        configured(),
      ]).findEvidence(QUERY),
    ).toEqual(await file.findEvidence(QUERY));
  });

  it('keeps both dates of birth when sources differ, so the age is unknown', async () => {
    const { datesOfBirth } = await new CombinedRecruitmentEvidenceSource([
      configured({
        datesOfBirth: [dateOfBirth({ dateOfBirth: '2001-02-03' })],
      }),
      configured({
        datesOfBirth: [
          dateOfBirth({
            ...PROVIDER,
            recordId: 'other',
            dateOfBirth: '2001-03-02',
          }),
        ],
      }),
    ]).findEvidence(QUERY);

    expect(datesOfBirth).toHaveLength(2);
    expect(
      ageFinding(
        citeDatesOfBirth(datesOfBirth, ASSESSED_ON),
        ASSESSED_ON,
        null,
      ),
    ).toMatchObject({ status: 'unknown', reason: 'conflicting_evidence' });
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining('Different dates of birth'),
    );
  });

  it('reports different destinations of the latest transfer as conflicting', async () => {
    const { completedTransfers } = await new CombinedRecruitmentEvidenceSource([
      configured({ completedTransfers: [completedTransfer()] }),
      configured({
        completedTransfers: [
          completedTransfer({
            ...PROVIDER,
            recordId: 'other',
            toClubId: 'c_elsewhere',
          }),
        ],
      }),
    ]).findEvidence(QUERY);

    expect(
      recentTransferFinding(
        citeTransfers(completedTransfers, ASSESSED_ON),
        ASSESSED_ON,
        365,
        null,
      ).status,
    ).toBe('conflicting');
  });

  it('fails as a whole, never presenting one source as all there is', async () => {
    const failing = {
      findEvidence: vi.fn().mockRejectedValue(new Error('down')),
    };
    const service = new RecruitmentEvidenceService(
      new CombinedRecruitmentEvidenceSource([
        configured({ datesOfBirth: [dateOfBirth()] }),
        failing,
      ]),
    );

    expect(await service.gather(QUERY)).toMatchObject({
      status: 'failed',
      records: noRecruitmentEvidence(),
    });
  });

  it('rejects a record id that two sources use', async () => {
    const source = configured({ datesOfBirth: [dateOfBirth()] });

    await expect(
      new CombinedRecruitmentEvidenceSource([source, source]).findEvidence(
        QUERY,
      ),
    ).rejects.toThrow('more than one source');
  });
});

describe('ApiFootballRecruitmentEvidenceSource', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('finds nothing before the migration is applied', async () => {
    const missing = Object.assign(new Error('relation does not exist'), {
      driverError: { code: '42P01' },
    });
    const source = new ApiFootballRecruitmentEvidenceSource({
      query: vi.fn().mockRejectedValue(missing),
    });

    expect(await source.findEvidence(QUERY)).toEqual(noRecruitmentEvidence());
  });

  it('passes any other database failure on', async () => {
    const source = new ApiFootballRecruitmentEvidenceSource({
      query: vi.fn().mockRejectedValue(new Error('connection lost')),
    });

    await expect(source.findEvidence(QUERY)).rejects.toThrow('connection lost');
  });

  it('gives no transfers when the latest goes to an unmapped club', () => {
    const older = {
      playerId: 'p_1',
      toClubId: 'c_1',
      completedDate: '2020-01-01',
    };
    const latest = { ...older, toClubId: null, completedDate: '2026-07-01' };

    expect(usableTransfers([latest, older])).toEqual([]);
    expect(
      usableTransfers([older, { ...latest, completedDate: '2019-01-01' }]),
    ).toEqual([older]);
  });

  it('gives the latest transfers when there are many', () => {
    const transfers = Array.from({ length: 12 }, (_, index) => ({
      playerId: 'p_1',
      toClubId: `c_${index}`,
      completedDate: `${2010 + index}-07-01`,
    }));

    expect(usableTransfers(transfers)).toHaveLength(MAX_TRANSFERS_PER_PLAYER);
    expect(usableTransfers(transfers)[0].completedDate).toBe('2021-07-01');
  });
});
