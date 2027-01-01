import type { DataSource } from 'typeorm';
import { beforeEach, describe, expect, it } from 'vitest';
import { IdentityMappingRepository } from './identity-mapping.repository.js';
import type { IdentityMapping } from './identity-mapping.types.js';
import { reviewEntries } from './mapping-review.rules.js';

/*
 * Which statements a decision sends. What they do to a database is covered by
 * test/api-football-evidence.e2e-spec.ts, which CI does not run.
 */
describe('IdentityMappingRepository decisions', () => {
  const player = {
    playerId: 'p_1',
    name: 'Alex Example',
    clubId: 't_1',
    clubName: 'Club',
    shirtNumber: '9',
  };
  const suggested: IdentityMapping = {
    canonicalId: 'p_1',
    canonicalName: 'Alex Example',
    providerId: '7',
    providerName: 'A. Example',
    status: 'suggested',
    evidence: { observedClubId: 't_1', providerClubId: '42' },
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    updatedAt: new Date('2026-01-02T00:00:00Z'),
  };
  const approved: IdentityMapping = {
    ...suggested,
    status: 'approved',
    reviewedBy: 'First',
  };

  const club: IdentityMapping = {
    ...suggested,
    canonicalId: 't_1',
    providerId: '42',
    status: 'approved',
  };

  let stored: IdentityMapping[];
  let hasLog: boolean;
  let statements: string[];
  let parameters: unknown[][];
  let isolation: string | null;

  const manager = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push(sql);
      parameters.push(values);

      if (sql.includes('to_regclass')) {
        return [{ present: hasLog }];
      }

      if (sql.includes('football_lineups')) {
        return [player];
      }

      if (sql.includes('AS catalogued')) {
        return [{ name: 'Club', catalogued: 5 }];
      }

      if (!sql.includes('m.match_evidence AS evidence')) {
        return [{}];
      }

      return sql.includes('football_club_identity') ? [club] : stored;
    },
  };
  const repository = new IdentityMappingRepository({
    transaction: async (...args: unknown[]) => {
      isolation = args.length > 1 ? (args[0] as string) : null;

      return (args.at(-1) as (on: typeof manager) => unknown)(manager);
    },
  } as unknown as DataSource);

  const isWrite = (sql: string) => /\b(INSERT|UPDATE|DELETE)\b/.test(sql);
  const writes = () => statements.filter(isWrite);
  const written = () =>
    parameters.filter((_values, index) => isWrite(statements[index]));
  const decision = {
    entity: 'player' as const,
    canonicalId: 'p_1',
    providerId: '7',
    reviewedBy: 'Second',
  };
  const approveBatch = (dryRun: boolean, reviewToken?: string) => {
    const [entry] = reviewEntries([player], [suggested], [club]);

    return repository.approveSelections(
      {
        clubId: 't_1',
        selections: [
          {
            playerId: 'p_1',
            providerId: '7',
            note: null,
            reviewToken: reviewToken ?? entry.reviewToken,
          },
        ],
      },
      { reviewedBy: 'Second', dryRun },
    );
  };

  beforeEach(() => {
    stored = [suggested];
    hasLog = true;
    statements = [];
    parameters = [];
    isolation = null;
  });

  it('writes the mapping and the log of a batch', async () => {
    expect(await approveBatch(false)).toMatchObject({
      accepted: true,
      approved: 1,
      batchId: expect.any(String),
    });
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toContain('football_identity_mapping_reviews');
  });

  it('writes nothing in a dry run, which is read only from the start', async () => {
    expect(await approveBatch(true)).toMatchObject({
      accepted: true,
      approved: 0,
      batchId: null,
      results: [{ outcome: 'valid' }],
    });
    expect(statements[0]).toBe('SET TRANSACTION READ ONLY');
    expect(writes()).toEqual([]);
  });

  it('writes nothing when a selection is refused', async () => {
    expect(await approveBatch(false, 'stale')).toMatchObject({
      accepted: false,
      approved: 0,
    });
    expect(writes()).toEqual([]);
  });

  it('writes nothing for what is approved already', async () => {
    stored = [approved];

    expect(await approveBatch(false)).toMatchObject({
      accepted: true,
      approved: 0,
      batchId: null,
      results: [{ outcome: 'already_approved', approvedBy: 'First' }],
    });
    await expect(
      repository.approve({
        entity: 'player',
        canonicalId: 'p_1',
        providerId: '7',
        reviewedBy: 'Second',
        note: 'Again.',
      }),
    ).resolves.toMatchObject({ reviewedBy: 'First' });
    expect(writes()).toEqual([]);
  });

  it('refuses a single approval that lacks a note, and writes nothing', async () => {
    stored = [{ ...suggested, status: 'ambiguous' }];

    await expect(
      repository.approve({ ...decision, note: null }),
    ).rejects.toThrow('a note has to say');
    expect(writes()).toEqual([]);
  });

  it.each([
    ['approval', 'approve', 'approved'],
    ['rejection', 'reject', 'rejected'],
  ] as const)(
    'writes the mapping and the log of a single %s',
    async (_name, method, status) => {
      await repository[method]({ ...decision, note: 'Checked.' });

      expect(writes()).toHaveLength(2);
      expect(writes()[0]).toContain('football_player_identity_mappings');
      expect(written()[0]).toEqual([
        'api-football',
        '7',
        'p_1',
        status,
        'Second',
        'Checked.',
      ]);
      expect(writes()[1]).toContain('football_identity_mapping_reviews');
      // The status before it, and no batch.
      expect(written()[1]).toEqual([
        'api-football',
        '7',
        'p_1',
        'player',
        'suggested',
        null,
      ]);
    },
  );

  it('reports the open mappings and totals of a club, read only', async () => {
    expect(await repository.reviewClub('t_1')).toMatchObject({
      club: { clubId: 't_1', name: 'Club', mappings: [{ providerId: '42' }] },
      totals: {
        club: {
          players: 1,
          approved: 0,
          withoutApprovedMapping: 1,
          awaitingReview: 1,
        },
        allPlayers: {
          players: 5,
          approved: 0,
          withoutApprovedMapping: 5,
          awaitingReview: 1,
        },
      },
      mappings: [
        {
          decision: null,
          playerId: 'p_1',
          providerId: '7',
          noteRequired: false,
          clubMappingApproved: true,
        },
      ],
    });
    expect(isolation).toBe('REPEATABLE READ');
    expect(statements[0]).toBe('SET TRANSACTION READ ONLY');
    expect(writes()).toEqual([]);
  });

  it('leaves a rejection to its first reviewer', async () => {
    stored = [{ ...approved, status: 'rejected' }];

    await expect(
      repository.reject({
        entity: 'player',
        canonicalId: 'p_1',
        providerId: '7',
        reviewedBy: 'Second',
        note: null,
      }),
    ).resolves.toMatchObject({ reviewedBy: 'First' });
    expect(writes()).toEqual([]);
  });

  it('decides nothing without the log', async () => {
    hasLog = false;

    await expect(approveBatch(false)).rejects.toThrow('14-identity-mapping');
    expect(writes()).toEqual([]);
  });
});
