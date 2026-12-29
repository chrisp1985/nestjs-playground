import 'reflect-metadata';

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module.js';
import {
  AgentLlmService,
  type AgentLlmRequest,
  type AgentLlmResponse,
} from '../src/agent/agent-llm.service.js';
import {
  ACADEMY_PROMOTION_TOOLS,
  CLUB_ANALYSIS_TOOLS,
} from '../src/agent/agent-tool-sets.js';
import { AgentExecutionSubmissionService } from '../src/agent/runs/agent-execution-submission.service.js';
import { AgentExecutionWorkerService } from '../src/agent/runs/agent-execution-worker.service.js';
import { AgentRunService } from '../src/agent/runs/agent-run.service.js';
import { AGENT_RUN_PROCESSING_LEASE_MS } from '../src/agent/runs/agent-run.lease.js';
import { TransferFeasibilityService } from '../src/football/transfer-analysis/feasibility/transfer-feasibility.service.js';
import {
  DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
  TRANSFER_FEASIBILITY_THRESHOLDS,
} from '../src/football/transfer-analysis/feasibility/transfer-feasibility.thresholds.js';
import { ConfiguredRecruitmentEvidenceSource } from '../src/football/transfer-analysis/recruitment-evidence/configured-recruitment-evidence.source.js';
import { ConfiguredClubRecruitmentProfileSource } from '../src/football/transfer-analysis/recruitment-preference/club-recruitment-profile.source.js';
import { RecruitmentEvidenceService } from '../src/football/transfer-analysis/recruitment-evidence/recruitment-evidence.service.js';
import { TransferAnalysisService } from '../src/football/transfer-analysis/transfer-analysis.service.js';
import {
  DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  TRANSFER_ANALYSIS_LEASE_MARGIN_MS,
} from '../src/football/transfer-analysis/transfer-analysis.limits.js';
import { parseTransferAnalysisResult } from '../src/football/transfer-analysis/transfer-analysis.validation.js';
import { AgentExecutionConsumerService } from '../src/sqs/agent-execution-consumer.service.js';
import { AgentExecutionPublisherService } from '../src/sqs/agent-execution-publisher.service.js';
import { DocumentIngestionConsumerService } from '../src/sqs/document-ingestion-consumer.service.js';
import type { AgentExecutionMessage } from '../src/sqs/messages/agent-execution.message.js';
import { SqsConsumerService } from '../src/sqs/sqs-consumer.service.js';

/*
 * Durable transfer analysis through the real AppModule and the docker
 * Postgres: HTTP submission, the persisted request, the worker, the real
 * TransferAnalysisService, tools and event persistence.
 *
 * Nothing external is called: the LLM is a scripted fake, the SQS publisher
 * records messages instead of sending them, and every SQS consumer is replaced
 * so that app.init() starts no polling. Every run created here is deleted.
 */

/** A club id that cannot be in the ingested data. */
const UNKNOWN_CLUB = 'c_e2e_unknown_club';
const SEASON = '2026/2027';
const LEAGUE = 'l_4WFCIZ';

describe('Transfer analysis execution (e2e)', () => {
  /** Some club of the ingested data; excluded clubs must exist. */
  let knownClub: string;
  let app: INestApplication;
  let dataSource: DataSource;
  let runs: AgentRunService;
  let worker: AgentExecutionWorkerService;

  const published: AgentExecutionMessage[] = [];
  const llmRequests: AgentLlmRequest[] = [];
  const script: AgentLlmResponse[] = [];
  const createdRunIds: string[] = [];

  const usage = {
    input_tokens: 10,
    output_tokens: 5,
  } as AgentLlmResponse['usage'];

  const toolUse = (name: string, input: unknown): AgentLlmResponse => ({
    stop_reason: 'tool_use',
    usage,
    content: [
      {
        type: 'tool_use',
        id: `toolu_${llmRequests.length + script.length}`,
        name,
        input,
        caller: { type: 'direct' },
      },
    ],
  });

  const text = (value: unknown): AgentLlmResponse => ({
    stop_reason: 'end_turn',
    usage,
    content: [
      {
        type: 'text',
        text: JSON.stringify(value),
        citations: null,
      },
    ],
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AgentLlmService)
      .useValue({
        async complete(llmRequest: AgentLlmRequest) {
          llmRequests.push({
            ...llmRequest,
            messages: structuredClone(llmRequest.messages),
          });

          const next = script.shift();

          if (!next) {
            throw new Error('Fake LLM script exhausted');
          }

          return next;
        },
      } satisfies AgentLlmService)
      .overrideProvider(AgentExecutionPublisherService)
      .useValue({
        async publish(message: AgentExecutionMessage) {
          published.push(message);

          return 'fake-message-id';
        },
      })
      .overrideProvider(AgentExecutionConsumerService)
      .useValue({})
      .overrideProvider(SqsConsumerService)
      .useValue({})
      .overrideProvider(DocumentIngestionConsumerService)
      .useValue({})
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();

    dataSource = app.get(DataSource);
    runs = app.get(AgentRunService);
    worker = app.get(AgentExecutionWorkerService);

    const [club]: { clubId: string }[] = await dataSource.query(
      'SELECT home_club_id AS "clubId" FROM football_matches WHERE league_id = $1 LIMIT 1',
      [LEAGUE],
    );

    knownClub = club.clubId;
  });

  beforeEach(() => {
    published.length = 0;
    llmRequests.length = 0;
    script.length = 0;
  });

  afterEach(async () => {
    if (createdRunIds.length > 0) {
      await dataSource.query(
        'DELETE FROM agent_runs WHERE "runId" = ANY($1::uuid[])',
        [createdRunIds],
      );

      createdRunIds.length = 0;
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  async function runCount(subjectId: string): Promise<number> {
    const [row]: { count: string }[] = await dataSource.query(
      'SELECT count(*) FROM agent_runs WHERE "subjectId" = $1',
      [subjectId],
    );

    return Number(row.count);
  }

  async function submit(body: unknown): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/football/transfer-analyses')
      .send(body as object)
      .expect(202);

    createdRunIds.push(response.body.runId);

    return response.body.runId;
  }

  describe('dependency injection', () => {
    it('resolves the worker, submission and transfer analysis from AppModule', () => {
      expect(worker).toBeInstanceOf(AgentExecutionWorkerService);
      expect(app.get(AgentExecutionSubmissionService)).toBeInstanceOf(
        AgentExecutionSubmissionService,
      );
      expect(app.get(TransferAnalysisService)).toBeInstanceOf(
        TransferAnalysisService,
      );
    });

    it('wires the feasibility layer, with its evidence source and thresholds', () => {
      const analysis = app.get(TransferAnalysisService);
      const evidence = app.get(RecruitmentEvidenceService, { strict: false });

      expect(Reflect.get(analysis, 'recruitmentEvidence')).toBe(evidence);
      expect(Reflect.get(evidence, 'source')).toBeInstanceOf(
        ConfiguredRecruitmentEvidenceSource,
      );
      expect(Reflect.get(analysis, 'profiles')).toBeInstanceOf(
        ConfiguredClubRecruitmentProfileSource,
      );
      expect(Reflect.get(analysis, 'feasibility')).toBeInstanceOf(
        TransferFeasibilityService,
      );
      expect(app.get(TRANSFER_FEASIBILITY_THRESHOLDS)).toEqual(
        DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
      );
    });

    it('keeps the transfer analysis timeout within the processing lease', () => {
      const limits = app.get(TRANSFER_ANALYSIS_EXECUTION_LIMITS);

      expect(limits).toEqual(DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS);
      expect(
        limits.timeoutMs + TRANSFER_ANALYSIS_LEASE_MARGIN_MS,
      ).toBeLessThanOrEqual(AGENT_RUN_PROCESSING_LEASE_MS);
    });
  });

  describe('POST /football/transfer-analyses', () => {
    it('stores the normalised criteria and queues the run ID only', async () => {
      const response = await request(app.getHttpServer())
        .post('/football/transfer-analyses')
        .send({
          clubId: UNKNOWN_CLUB,
          season: SEASON,
          recruitmentLeagueIds: [LEAGUE, LEAGUE],
          recommendationCount: 2,
          positions: ['striker'],
        })
        .expect(202);

      createdRunIds.push(response.body.runId);

      expect(response.body).toEqual({
        runId: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        ),
        status: 'queued',
      });

      expect(published).toEqual([{ runId: response.body.runId }]);

      const run = await runs.findById(response.body.runId);

      expect(run).toMatchObject({
        runType: 'football_transfer_analysis',
        subjectId: UNKNOWN_CLUB,
        status: 'queued',
        result: null,
        request: {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
          leagueId: null,
          recruitmentLeagueIds: [LEAGUE],
          recommendationCount: 2,
          positions: ['striker'],
        },
      });
    });

    it('stores a normalised recruitment policy, which the worker reads back', async () => {
      const runId = await submit({
        clubId: UNKNOWN_CLUB,
        season: SEASON,
        recommendationCount: 1,
        recruitmentPolicy: {
          maxFeePerPlayerGbp: 20_000_000,
          excludedSellingClubIds: [knownClub, ` ${knownClub} `],
          budgetEnforcement: 'strict',
        },
      });
      const recruitmentPolicy = {
        maxFeePerPlayerGbp: 20_000_000,
        excludedSellingClubIds: [knownClub],
        budgetEnforcement: 'strict',
      };

      expect((await runs.findById(runId))?.request).toEqual({
        clubId: UNKNOWN_CLUB,
        season: SEASON,
        leagueId: null,
        recruitmentLeagueIds: null,
        recommendationCount: 1,
        positions: null,
        recruitmentPolicy,
      });

      script.push(
        toolUse('get_team_tactical_profile', {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
        }),
        text({
          tacticalAssessment: {
            status: 'insufficient_evidence',
            summary: 'No matches of the club were found.',
            characteristics: [],
            limitations: [],
          },
          squadNeeds: [],
          missingEvidence: ['Matches of the club.'],
        }),
      );

      await worker.process(runId, 1);

      const run = await runs.findById(runId);
      const stored = run?.result as { result: unknown };

      expect(run?.status).toBe('completed');
      expect(parseTransferAnalysisResult(stored.result).criteria).toMatchObject(
        {
          recruitmentPolicy,
        },
      );
      // The LLM is not told of the policy.
      expect(JSON.stringify(llmRequests)).not.toContain(knownClub);
    });

    it('rejects an excluded club that is not in the local data', async () => {
      const before = await runCount(UNKNOWN_CLUB);
      const response = await request(app.getHttpServer())
        .post('/football/transfer-analyses')
        .send({
          clubId: UNKNOWN_CLUB,
          season: SEASON,
          recommendationCount: 1,
          recruitmentPolicy: {
            excludedSellingClubIds: [knownClub, 'c_e2e_rival'],
          },
        })
        .expect(400);

      expect(response.body.message).toEqual([
        'request.recruitmentPolicy.excludedSellingClubIds has clubs that are not in the local club data: c_e2e_rival',
      ]);
      expect(await runCount(UNKNOWN_CLUB)).toBe(before);
      expect(published).toEqual([]);
    });

    it('stores no policy key for a request without one', async () => {
      const runId = await submit({
        clubId: UNKNOWN_CLUB,
        season: SEASON,
        recommendationCount: 1,
      });

      expect((await runs.findById(runId))?.request).not.toHaveProperty(
        'recruitmentPolicy',
      );
    });

    it.each([
      ['an empty body', {}],
      [
        'an invalid recruitment policy',
        {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
          recommendationCount: 1,
          recruitmentPolicy: { totalTransferBudgetGbp: 50 },
        },
      ],
      [
        'an unknown field',
        {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
          recommendationCount: 1,
          transferBudget: 50,
        },
      ],
      [
        'a non-integer count',
        {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
          recommendationCount: 1.5,
        },
      ],
      [
        'an empty league list',
        {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
          recommendationCount: 1,
          recruitmentLeagueIds: [],
        },
      ],
    ])(
      'rejects %s with 400, storing and queuing nothing',
      async (_label, body) => {
        const before = await runCount(UNKNOWN_CLUB);

        const response = await request(app.getHttpServer())
          .post('/football/transfer-analyses')
          .send(body)
          .expect(400);

        expect(response.body).toMatchObject({
          statusCode: 400,
          error: 'Bad Request',
          message: expect.arrayContaining([expect.any(String)]),
        });
        expect(await runCount(UNKNOWN_CLUB)).toBe(before);
        expect(published).toEqual([]);
      },
    );
  });

  describe('worker', () => {
    it('completes an insufficient_evidence analysis and persists its events, result and usage', async () => {
      const runId = await submit({
        clubId: UNKNOWN_CLUB,
        season: SEASON,
        recommendationCount: 2,
      });

      script.push(
        toolUse('get_team_tactical_profile', {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
        }),
        text({
          tacticalAssessment: {
            status: 'insufficient_evidence',
            summary: 'No matches of the club were found.',
            characteristics: [],
            limitations: [],
          },
          squadNeeds: [],
          missingEvidence: ['Matches of the club.'],
        }),
      );

      await worker.process(runId, 1);

      const run = await runs.findById(runId);

      expect(run).toMatchObject({
        status: 'completed',
        errorMessage: null,
        processingToken: null,
      });

      const stored = run?.result as {
        result: unknown;
        usage: Record<string, number>;
      };

      expect(Object.keys(stored).sort()).toEqual(['result', 'usage']);
      expect(parseTransferAnalysisResult(stored.result)).toMatchObject({
        outcome: 'insufficient_evidence',
        recommendations: [],
        missingEvidence: ['Matches of the club.'],
        criteria: { clubId: UNKNOWN_CLUB },
      });
      expect(stored.usage).toMatchObject({
        llmCalls: 2,
        toolCalls: 1,
        inputTokens: 20,
        outputTokens: 10,
      });

      const events = await runs.listEvents(runId);

      expect(events.length).toBeGreaterThan(0);
      expect(events.map((event) => event.sequence)).toEqual(
        events.map((_, index) => index + 1),
      );
      // The unknown club is a tool refusal (not found), which the
      // workflow reports as missing evidence rather than a failure.
      expect(events.map((event) => event.eventType)).toEqual([
        'agent_started',
        'phase_started',
        'llm_call_started',
        'llm_call_completed',
        'tool_requested',
        'tool_started',
        'tool_failed',
        'llm_call_started',
        'llm_call_completed',
        'phase_completed',
        'phase_started',
        'phase_completed',
        'phase_started',
        'phase_completed',
        'agent_completed',
      ]);

      // The transfer workflow is offered its read-only tools only.
      for (const llmRequest of llmRequests) {
        expect(llmRequest.tools.map((tool) => tool.name).sort()).toEqual(
          [...CLUB_ANALYSIS_TOOLS].sort(),
        );
      }

      // A duplicate delivery of the completed run changes nothing.
      await worker.process(runId, 2);

      expect(llmRequests).toHaveLength(2);
      expect(await runs.listEvents(runId)).toHaveLength(events.length);
    });

    it('queues a run for retry, with the reason, when the club analysis returns a malformed draft', async () => {
      const runId = await submit({
        clubId: UNKNOWN_CLUB,
        season: SEASON,
        recommendationCount: 2,
      });

      // The first live run: tactical limitations returned as strings.
      script.push(
        toolUse('get_team_tactical_profile', {
          clubId: UNKNOWN_CLUB,
          season: SEASON,
        }),
        text({
          tacticalAssessment: {
            status: 'insufficient_evidence',
            summary: 'No matches of the club were found.',
            characteristics: [],
            limitations: ['No ingested matches', 'No tactical metrics'],
          },
          squadNeeds: [],
          missingEvidence: ['Matches of the club.'],
        }),
      );

      await expect(worker.process(runId, 1)).rejects.toThrow(
        'tacticalAssessment.limitations[0] must be an object',
      );

      const reason =
        'The club analysis finished, but its draft failed validation: ' +
        'tacticalAssessment.limitations[0] must be an object; ' +
        'tacticalAssessment.limitations[1] must be an object.';

      expect(await runs.findById(runId)).toMatchObject({
        status: 'queued',
        result: null,
        processingToken: null,
        errorMessage: `Attempt 1 of 3 failed: ${reason} Retry pending.`,
      });

      const events = await runs.listEvents(runId);

      // Never a completion: the workflow failed after the club analysis.
      expect(events.map((event) => event.eventType).slice(-2)).toEqual([
        'agent_failed',
        'attempt_failed',
      ]);
      expect(events.at(-1)?.payload).toMatchObject({
        type: 'attempt_failed',
        attempt: 1,
        maxAttempts: 3,
        retryScheduled: true,
        error: reason,
      });

      // The run, as the React client reads it.
      const response = await request(app.getHttpServer())
        .get(`/agent-runs/${runId}`)
        .expect(200);

      expect(response.body).toMatchObject({
        status: 'queued',
        errorMessage: `Attempt 1 of 3 failed: ${reason} Retry pending.`,
      });
    });

    it('fails a run with an invalid stored request without calling the LLM', async () => {
      const run = await runs.create(
        'football_transfer_analysis',
        UNKNOWN_CLUB,
        {
          clubId: 'c_someone_else',
          season: SEASON,
          recommendationCount: 1,
        },
      );

      createdRunIds.push(run.runId);

      await worker.process(run.runId, 1);

      expect(await runs.findById(run.runId)).toMatchObject({
        status: 'failed',
        errorMessage: 'Invalid transfer analysis request',
        result: null,
      });
      expect(llmRequests).toEqual([]);
      expect(await runs.listEvents(run.runId)).toEqual([]);
    });

    it('fails a transfer run with no stored request without calling the LLM', async () => {
      const run = await runs.create('football_transfer_analysis', UNKNOWN_CLUB);

      createdRunIds.push(run.runId);

      await worker.process(run.runId, 1);

      expect(await runs.findById(run.runId)).toMatchObject({
        status: 'failed',
        errorMessage: 'Invalid transfer analysis request',
      });
      expect(llmRequests).toEqual([]);
    });

    it('still executes academy promotion assessments', async () => {
      const response = await request(app.getHttpServer())
        .post('/academy/ACA-003/promotion-assessments')
        .expect(202);

      createdRunIds.push(response.body.runId);
      expect(published).toEqual([{ runId: response.body.runId }]);

      script.push(
        toolUse('get_academy_player', { playerId: 'ACA-003' }),
        text({
          recommendation: 'insufficient_evidence',
          summary: 'Key readiness evidence is missing.',
          reasons: ['Training attendance is not recorded.'],
          missingEvidence: ['Training attendance.'],
          policyChunkIds: [],
        }),
      );

      await worker.process(response.body.runId, 1);

      const run = await runs.findById(response.body.runId);

      expect(run).toMatchObject({
        runType: 'academy_promotion',
        subjectId: 'ACA-003',
        request: null,
        status: 'completed',
        result: {
          playerId: 'ACA-003',
          assessment: {
            recommendation: 'insufficient_evidence',
          },
          usage: expect.objectContaining({ llmCalls: 2 }),
        },
      });

      for (const llmRequest of llmRequests) {
        expect(llmRequest.tools.map((tool) => tool.name).sort()).toEqual(
          [...ACADEMY_PROMOTION_TOOLS].sort(),
        );
      }
    });
  });

  describe('GET /football/clubs', () => {
    it('lists the distinct clubs observed in the league and season', async () => {
      const response = await request(app.getHttpServer())
        .get('/football/clubs')
        .query({ leagueId: LEAGUE, season: SEASON })
        .expect(200);

      const clubs: {
        clubId: string;
        name: string;
        imageUrl: string | null;
      }[] = response.body;

      const expected: { clubId: string }[] = await dataSource.query(
        `SELECT home_club_id AS "clubId" FROM football_matches
                 WHERE league_id = $1 AND season = $2
                 UNION
                 SELECT away_club_id FROM football_matches
                 WHERE league_id = $1 AND season = $2`,
        [LEAGUE, SEASON],
      );

      expect(clubs.length).toBeGreaterThan(0);
      expect(clubs.map((club) => club.clubId).sort()).toEqual(
        expected.map((club) => club.clubId).sort(),
      );

      for (const club of clubs) {
        expect(Object.keys(club).sort()).toEqual([
          'clubId',
          'imageUrl',
          'name',
        ]);
      }
    });

    it('returns an empty list for a league without ingested matches', async () => {
      await request(app.getHttpServer())
        .get('/football/clubs')
        .query({ leagueId: 'l_e2e_unknown', season: SEASON })
        .expect(200, []);
    });

    it.each([
      [{ season: SEASON }],
      [{ leagueId: LEAGUE }],
      [{ leagueId: '', season: SEASON }],
      ['leagueId=a&leagueId=b&season=2026%2F2027'],
    ])('rejects %j with 400', async (query) => {
      await request(app.getHttpServer())
        .get('/football/clubs')
        .query(query)
        .expect(400);
    });
  });
});
