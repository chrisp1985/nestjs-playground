import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestAllowance } from '../api-football-request-budget.js';
import { ApiFootballClient } from '../api-football.client.js';
import { ApiFootballIngestionService } from './api-football-ingestion.service.js';
import { EvidenceRepository } from './evidence.repository.js';

/*
 * What a retrieval that fails leaves alone. The client and the repository are
 * real; the provider and the database are not.
 */
describe('ApiFootballIngestionService with several pages of transfers', () => {
  const fetchMock = vi.fn();
  let statements: { sql: string; parameters: unknown[] }[];

  const query = async (sql: string, parameters: unknown[] = []) => {
    statements.push({ sql, parameters });

    if (sql.includes('JOIN football_players')) {
      return [
        {
          playerId: 'p_1',
          name: 'Alex Example',
          providerPlayerId: '7',
          lastIngestedAt: null,
        },
      ];
    }

    // One transfer is stored that no page below lists.
    return sql.includes('withdrawn_at IS NOT NULL AS withdrawn')
      ? [{ entryKey: 'old', fromName: 'A', toName: 'B', withdrawn: false }]
      : [];
  };
  const dataSource = {
    query,
    transaction: async (work: (manager: unknown) => unknown) => work({ query }),
  } as unknown as DataSource;

  const transferPage = (current: number, total: number) =>
    Response.json({
      errors: [],
      paging: { current, total },
      response: [
        {
          player: { id: 7, name: 'Alex Example' },
          update: '2025-01-01T00:00:00Z',
          transfers: [
            {
              date: `202${current}-07-01`,
              type: 'Loan',
              teams: {
                in: { id: 42, name: 'To' },
                out: { id: 5, name: 'From' },
              },
            },
          ],
        },
      ],
    });

  const ingest = (totals: number[]) => {
    // The profile comes first; the provider has none.
    fetchMock.mockResolvedValueOnce(
      Response.json({ errors: [], response: [] }),
    );
    totals.forEach((total, index) =>
      fetchMock.mockResolvedValueOnce(transferPage(index + 1, total)),
    );

    const service = new ApiFootballIngestionService(
      new ApiFootballClient(
        new ConfigService({
          API_FOOTBALL_API_KEY: 'key',
          API_FOOTBALL_BASE_URL: 'https://football.invalid',
          API_FOOTBALL_MIN_INTERVAL_MS: 0,
        }),
        { reserve: vi.fn() },
      ),
      { remaining: async () => 50, dailyLimit: 100 },
      new EvidenceRepository(dataSource),
      { list: async () => [] },
    );

    return service.ingest({
      playerIds: ['p_1'],
      limit: 1,
      minAgeHours: 0,
      allowance: new RequestAllowance(10),
      dryRun: false,
    });
  };
  const writes = () =>
    statements.filter(({ sql }) => /\b(INSERT|UPDATE|DELETE)\b/.test(sql));

  beforeEach(() => {
    statements = [];
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['falls', [3, 2]],
    ['grows', [2, 3]],
  ])(
    'writes nothing when the page count %s, and leaves the player due',
    async (_name, totals) => {
      const summary = await ingest(totals);

      expect(summary).toMatchObject({
        players: [
          {
            playerId: 'p_1',
            outcome: 'failed',
            reason: expect.stringContaining('paging.total'),
          },
        ],
        records: { imported: 0, updated: 0, failed: 1 },
        // Other players can still be ingested.
        stoppedEarly: null,
      });
      // Neither evidence, nor a withdrawal, nor the time of ingestion.
      expect(writes()).toEqual([]);
    },
  );

  it('stores a complete history, and withdraws what it lacks', async () => {
    const summary = await ingest([2, 2]);

    expect(summary.players).toMatchObject([{ outcome: 'ingested' }]);

    const sent = writes();

    expect(sent).toHaveLength(4);
    expect(sent[0].sql).toContain('football_player_transfer_evidence');
    expect(sent[1].sql).toContain('football_player_transfer_evidence');
    expect(sent[2].sql).toContain('SET withdrawn_at');
    expect(sent[2].parameters[2]).toEqual(['old']);
    expect(sent[3].sql).toContain('last_ingested_at');
  });
});
