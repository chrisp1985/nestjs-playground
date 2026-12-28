import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module.js';
import { AgentLlmService } from '../src/agent/agent-llm.service.js';
import { ClubCompetitiveContextService } from '../src/football/league-results/club-competitive-context.service.js';
import { LeagueResultsReadRepository } from '../src/football/league-results/league-results-read.repository.js';
import { LeagueResultsRepository } from '../src/football/league-results/league-results.repository.js';
import { PitchApiClient } from '../src/football/providers/pitch-api.client.js';
import { CompetitiveContextAssessmentService } from '../src/football/transfer-analysis/competitive-context/competitive-context-assessment.service.js';
import {
  SEASON,
  storedLeague,
  type Form,
} from './support/competitive-context.fixtures.js';
import { LeagueStandingsEvidenceService } from '../src/football/transfer-analysis/competitive-context/league-standings-evidence.service.js';
import { TransferAnalysisService } from '../src/football/transfer-analysis/transfer-analysis.service.js';

/*
 * Competitive context wired through the real AppModule, over league results
 * in the docker Postgres. The module is compiled but not initialised, so no
 * SQS consumer starts, and the LLM is replaced. Every league id carries a
 * per-run prefix, and only those rows are deleted.
 */
describe('Competitive context (integration)', () => {
  const prefix = `itest-${randomUUID().slice(0, 8)}-`;
  const LEAGUE_1 = `${prefix}l1`;
  const LEAGUE_2 = `${prefix}l2`;

  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let evidence: LeagueStandingsEvidenceService;
  let assessment: CompetitiveContextAssessmentService;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AgentLlmService)
      .useValue({
        complete: async () => {
          throw new Error('No LLM call is expected');
        },
      })
      .compile();
    dataSource = moduleRef.get(DataSource);
    evidence = moduleRef.get(LeagueStandingsEvidenceService);
    assessment = moduleRef.get(CompetitiveContextAssessmentService);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Results go with their snapshot (ON DELETE CASCADE).
    await dataSource.query(
      'DELETE FROM football_league_result_snapshots WHERE league_id LIKE $1',
      [`${prefix}%`],
    );
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  async function store(leagueId: string, form: Form) {
    const { league, season, timestamps, listing, results } = storedLeague(
      leagueId,
      form,
    );

    await new LeagueResultsRepository(dataSource).saveSnapshot({
      league,
      season,
      fetchedAt: timestamps.fetchedAt,
      listing,
      results: results.toSorted((a, b) => (a.matchId < b.matchId ? -1 : 1)),
    });
  }

  const scope = (clubId: string, leagueId: string) => ({
    status: 'resolved' as const,
    club: { clubId, name: `Club ${clubId}` },
    league: { leagueId, name: null },
  });

  it('injects the real services into the transfer analysis, without PitchAPI', () => {
    const analysis = moduleRef.get(TransferAnalysisService);

    expect(Reflect.get(analysis, 'standings')).toBe(evidence);
    expect(Reflect.get(analysis, 'competitiveContext')).toBe(assessment);
    expect(evidence).toBeInstanceOf(LeagueStandingsEvidenceService);
    expect(Reflect.get(evidence, 'competitiveContext')).toBe(
      moduleRef.get(ClubCompetitiveContextService),
    );
    expect(() => moduleRef.get(PitchApiClient)).toThrow();
  });

  it('compares stored clubs of one league from a single read', async () => {
    await store(LEAGUE_1, { target: 'WLLLL', seller: 'WWWWD' });

    const read = vi.spyOn(
      moduleRef.get(LeagueResultsReadRepository),
      'findLeagueResults',
    );
    const standings = await evidence.gather(SEASON, [LEAGUE_1, LEAGUE_1]);
    const context = assessment.assess({
      season: SEASON,
      target: scope('target', LEAGUE_1),
      candidate: scope('seller', LEAGUE_1),
      standings,
    });

    expect(read).toHaveBeenCalledTimes(1);
    expect(context).toMatchObject({
      evidenceAvailability: 'complete',
      comparison: {
        kind: 'same_league',
        performance: 'target_lower',
        pointsPerGameDifference: -2,
      },
      sportingBarrier: { status: 'possible' },
    });
  });

  it('reports stored clubs of different leagues side by side', async () => {
    await store(LEAGUE_1, { target: 'WWWWW' });
    await store(LEAGUE_2, { seller: 'DDDDD' });

    const context = assessment.assess({
      season: SEASON,
      target: scope('target', LEAGUE_1),
      candidate: scope('seller', LEAGUE_2),
      standings: await evidence.gather(SEASON, [LEAGUE_1, LEAGUE_2]),
    });

    expect(context).toMatchObject({
      targetClub: { standing: { pointsPerGame: 3 } },
      candidateClub: { standing: { pointsPerGame: 1 } },
      comparison: { kind: 'cross_league' },
      sportingBarrier: { status: 'not_assessed' },
    });
  });

  it('reports an unknown league, another season and an ambiguous club as unavailable', async () => {
    await store(LEAGUE_1, { target: 'WWWWW' });

    const assess = async (season: string) =>
      assessment.assess({
        season,
        target: scope('target', LEAGUE_1),
        candidate: scope('seller', `${prefix}unknown`),
        standings: await evidence.gather(season, [
          LEAGUE_1,
          `${prefix}unknown`,
        ]),
      });

    expect(await assess(SEASON)).toMatchObject({
      evidenceAvailability: 'partial',
      candidateClub: { reason: 'no_stored_results' },
    });
    expect(await assess('1900/1901')).toMatchObject({
      evidenceAvailability: 'none',
      targetClub: { reason: 'no_stored_results' },
    });
    expect(
      assessment.assess({
        season: SEASON,
        target: scope('target', LEAGUE_1),
        candidate: { status: 'ambiguous_club' },
        standings: await evidence.gather(SEASON, [LEAGUE_1]),
      }),
    ).toMatchObject({
      candidateClub: { reason: 'ambiguous_club', club: null },
      comparison: { kind: 'not_compared' },
    });
  });
});
