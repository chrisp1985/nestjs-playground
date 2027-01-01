import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ApiFootballRequestBudget,
  RequestAllowance,
} from '../src/football/api-football/api-football-request-budget.js';
import { ApiFootballClient } from '../src/football/api-football/api-football.client.js';
import { IdentityMappingRepository } from '../src/football/api-football/identity/identity-mapping.repository.js';
import { IdentitySuggestionService } from '../src/football/api-football/identity/identity-suggestion.service.js';
import {
  ApiFootballIngestionService,
  type IngestionOptions,
} from '../src/football/api-football/ingestion/api-football-ingestion.service.js';
import { EvidenceRepository } from '../src/football/api-football/ingestion/evidence.repository.js';
import {
  citeTransfers,
  recentTransferFinding,
  unidentifiedTransferGap,
} from '../src/football/transfer-analysis/feasibility/transfer-feasibility.rules.js';
import { ApiFootballRecruitmentEvidenceSource } from '../src/football/transfer-analysis/recruitment-evidence/api-football-recruitment-evidence.source.js';
import { CombinedRecruitmentEvidenceSource } from '../src/football/transfer-analysis/recruitment-evidence/combined-recruitment-evidence.source.js';
import { ConfiguredRecruitmentEvidenceSource } from '../src/football/transfer-analysis/recruitment-evidence/configured-recruitment-evidence.source.js';
import { noRecruitmentEvidence } from '../src/football/transfer-analysis/recruitment-evidence/recruitment-evidence.types.js';
import {
  ageFinding,
  citeDatesOfBirth,
} from '../src/football/transfer-analysis/recruitment-preference/recruitment-preference.rules.js';
import { dateOfBirth } from './support/recruitment-evidence.fixtures.js';

/*
 * Runs against the docker Postgres, in a schema of its own that is created
 * from the real migrations and dropped afterwards: neither stored data nor
 * the real request ledger is touched. The provider is a stubbed fetch, and
 * every name is made up.
 *
 * It refuses to run against a database that is not on this machine, or on a
 * connection that sees any schema but its own.
 */
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];

/** Checked before connecting. An unset host is refused, not defaulted. */
function localHost(): string {
  const host = process.env.DB_HOST;

  if (host === undefined || !LOCAL_HOSTS.includes(host)) {
    throw new Error(
      `Refusing to run: DB_HOST must be one of ${LOCAL_HOSTS.join(', ')}`,
    );
  }

  return host;
}

/** Unqualified names then resolve to the test schema or not at all. */
async function assertIsolated(
  dataSource: DataSource,
  schema: string,
): Promise<void> {
  const [{ visible }]: { visible: string[] }[] = await dataSource.query(
    `SELECT current_schemas(false)::text[] AS visible`,
  );

  if (visible.length !== 1 || visible[0] !== schema) {
    throw new Error(
      `Refusing to write: the connection sees [${visible.join(', ')}], not only ${schema}`,
    );
  }
}

/** A migration, unless it could leave the schema it is applied in. */
function readMigration(file: string): string {
  const sql = readFileSync(`db/init/${file}`, 'utf8');

  if (/\bpublic"?\s*\.|\bsearch_path\b|\bset\s+schema\b/i.test(sql)) {
    throw new Error(`Refusing to apply ${file}: it names a schema of its own`);
  }

  return sql;
}

describe('API-Football evidence (integration)', () => {
  const schema = `itest_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const today = new Date().toISOString().slice(0, 10);
  const daysAgo = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const migration = () => readMigration('13-api-football-evidence.sql');
  const reviewMigration = () =>
    readMigration('14-identity-mapping-reviews.sql');

  let admin: DataSource;
  let dataSource: DataSource;
  let mappings: IdentityMappingRepository;
  let source: ApiFootballRecruitmentEvidenceSource;

  // --- Provider --------------------------------------------------------------

  const fetchMock = vi.fn();
  /** Response entries, or a whole answer, by path and query. */
  let provider: Record<string, unknown[] | (() => Response)>;

  const body = (response: unknown[]) => ({
    errors: [],
    paging: { current: 1, total: 1 },
    response,
  });

  const profile = (id: number, date: string | null) => ({
    player: {
      id,
      name: 'A. Alpha',
      firstname: 'Adam',
      lastname: 'Alpha',
      birth: { date, place: null, country: null },
      photo: `https://media.invalid/players/${id}.png`,
    },
  });

  const club = (id: number | null, name: string | null = `Club ${id}`) => ({
    id,
    name,
    logo: id === null ? null : `https://media.invalid/teams/${id}.png`,
  });

  const move = (
    date: string | null,
    from: number | null,
    to: number | null,
    type: string | null = 'N/A',
  ) => ({ date, type, teams: { in: club(to), out: club(from) } });

  const history = (id: number, transfers: unknown[]) => ({
    player: { id, name: 'A. Alpha' },
    update: '2026-11-01T00:00:00+00:00',
    transfers,
  });

  const squad = (id: number, players: [number, string, number | null][]) => ({
    team: club(id),
    players: players.map(([playerId, name, number]) => ({
      id: playerId,
      name,
      number,
    })),
  });

  // --- Services --------------------------------------------------------------

  class InstantClient extends ApiFootballClient {
    protected override async wait(): Promise<void> {}
  }

  function services(dailyLimit = 100) {
    const config = new ConfigService();
    vi.stubEnv('API_FOOTBALL_DAILY_REQUEST_LIMIT', String(dailyLimit));
    const budget = new ApiFootballRequestBudget(dataSource, config);
    const client = new InstantClient(config, budget);

    return {
      budget,
      suggestions: new IdentitySuggestionService(client, mappings),
      ingestion: new ApiFootballIngestionService(
        client,
        budget,
        new EvidenceRepository(dataSource),
        mappings,
      ),
    };
  }

  const ingest = (options: Partial<IngestionOptions> = {}, dailyLimit = 100) =>
    services(dailyLimit).ingestion.ingest({
      playerIds: null,
      limit: 5,
      minAgeHours: 0,
      allowance: new RequestAllowance(20),
      dryRun: false,
      ...options,
    });

  const approve = (
    entity: 'player' | 'club',
    canonicalId: string,
    providerId: number,
  ) =>
    mappings.approve({
      entity,
      canonicalId,
      providerId: String(providerId),
      reviewedBy: 'Test Reviewer',
      note: 'Made up for tests.',
    });

  const evidence = (playerIds = ['p_a']) =>
    source.findEvidence({ playerIds, clubIds: [] });

  const count = async (table: string): Promise<number> => {
    const [row] = await dataSource.query(
      `SELECT COUNT(*)::int AS count FROM ${table}`,
    );

    return row.count;
  };

  // --- Setup -----------------------------------------------------------------

  beforeAll(async () => {
    const connection = {
      type: 'postgres',
      host: localHost(),
      port: Number(process.env.DB_PORT),
      database: process.env.DB_NAME,
      username: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      synchronize: false,
      // Without public in the path, nothing here can reach the real tables.
      extra: { options: `-c search_path=${schema}` },
    } as const;

    admin = await new DataSource(connection).initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);

    dataSource = await new DataSource(connection).initialize();
    await assertIsolated(dataSource, schema);
    await dataSource.query(readMigration('10-football-recruitment.sql'));
    await dataSource.query(migration());
    await dataSource.query(reviewMigration());

    await dataSource.query(`
      INSERT INTO football_leagues VALUES ('l_1', 'Test League', 'Testland');
      INSERT INTO football_clubs (club_id, name) VALUES
        ('t_north', 'North Town'), ('t_south', 'South Town');
      INSERT INTO football_players (player_id, name) VALUES
        ('p_a', 'Adam Alpha'), ('p_b', 'Ben Bravo'), ('p_c', 'Carl Charlie'),
        ('p_d', 'Dan Delta'), ('p_e', 'Eli Echo');
      INSERT INTO football_matches VALUES
        ('m_1', 'l_1', '2026/2027', '2026-08-15', 'finished', 't_north', 't_south', 1, 0);
      INSERT INTO football_team_stats (match_id, club_id) VALUES
        ('m_1', 't_north'), ('m_1', 't_south');
      INSERT INTO football_lineups (match_id, player_id, club_id, is_starter, shirt_number) VALUES
        ('m_1', 'p_a', 't_north', true, '9'), ('m_1', 'p_b', 't_north', true, '4'),
        ('m_1', 'p_c', 't_north', true, '5'), ('m_1', 'p_d', 't_south', true, '6');
    `);

    mappings = new IdentityMappingRepository(dataSource);
    source = new ApiFootballRecruitmentEvidenceSource(dataSource);
  });

  beforeEach(() => {
    provider = {};
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => {
      const { pathname, search } = new URL(url);
      const answer = provider[`${pathname}${search}`];

      if (!answer) {
        throw new Error(`Unexpected request: ${pathname}${search}`);
      }

      return typeof answer === 'function'
        ? answer()
        : Response.json(body(answer));
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('API_FOOTBALL_API_KEY', 'test-key');
    vi.stubEnv('API_FOOTBALL_BASE_URL', 'https://football.invalid');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await dataSource.query(`
      TRUNCATE ${schema}.football_player_identity_mappings,
        ${schema}.football_club_identity_mappings,
        ${schema}.football_identity_mapping_reviews,
        ${schema}.football_player_birth_evidence,
        ${schema}.football_player_transfer_evidence,
        ${schema}.football_provider_images,
        ${schema}.football_provider_requests`);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }

    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.destroy();
    }
  });

  // --- Tests -----------------------------------------------------------------

  it('applies the migration again without losing anything', async () => {
    await approve('player', 'p_a', 1);
    await dataSource.query(migration());

    expect(await count('football_player_identity_mappings')).toBe(1);
  });

  describe('identity mapping', () => {
    const suggestPlayers = (searchProfiles = false) =>
      services().suggestions.suggestPlayers({
        clubIds: ['t_north'],
        playerIds: null,
        searchProfiles,
        allowance: new RequestAllowance(20),
        dryRun: false,
      });

    const suggestClubs = (clubIds: string[], dryRun = false) =>
      services().suggestions.suggestClubs({
        clubIds,
        limit: 5,
        allowance: new RequestAllowance(20),
        dryRun,
      });

    it('suggests a club by name and country, and approves nothing', async () => {
      provider['/teams?search=north+town'] = [
        { team: { id: 11, name: 'North Town', country: 'Testland' } },
        { team: { id: 12, name: 'North Town W', country: 'Testland' } },
      ];

      const report = await suggestClubs(['t_north']);

      expect(report.suggested).toMatchObject([
        { canonicalId: 't_north', providerId: '11', status: 'suggested' },
      ]);
      expect(await mappings.list('club', ['approved'])).toEqual([]);
    });

    it('leaves a club ambiguous on its name alone, or with a namesake', async () => {
      provider['/teams?search=north+town'] = [
        { team: { id: 11, name: 'North Town', country: 'Elsewhere' } },
      ];
      provider['/teams?search=south+town'] = [
        { team: { id: 21, name: 'South Town', country: 'Testland' } },
        { team: { id: 22, name: 'South Town FC', country: 'Testland' } },
      ];

      const report = await suggestClubs(['t_north', 't_south']);

      expect(report.suggested).toEqual([]);
      expect(report.ambiguous.map(({ providerId }) => providerId)).toEqual([
        '11',
        '21',
        '22',
      ]);
    });

    it('sends and writes nothing in a dry run', async () => {
      const report = await suggestClubs(['t_north'], true);

      expect(report).toMatchObject({ considered: 1, requestsUsed: 0 });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await count('football_club_identity_mappings')).toBe(0);
    });

    it('needs an approved club before it looks for players', async () => {
      const report = await suggestPlayers();

      expect(report.unresolved).toHaveLength(3);
      expect(report.unresolved[0].reason).toContain('no approved mapping');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('suggests, leaves ambiguous and reports players of a squad', async () => {
      await approve('club', 't_north', 11);
      provider['/players/squads?team=11'] = [
        squad(11, [
          [1, 'A. Alpha', 9],
          [2, 'B. Bravo', 4],
          [3, 'Ben Bravo', 14],
        ]),
      ];

      const report = await suggestPlayers();

      expect(report.suggested).toMatchObject([
        {
          canonicalId: 'p_a',
          providerId: '1',
          evidence: {
            nameMatch: 'initial_and_last_name',
            sameShirtNumber: true,
          },
        },
      ]);
      expect(report.ambiguous.map(({ providerId }) => providerId)).toEqual([
        '2',
        '3',
      ]);
      expect(report.unresolved).toMatchObject([{ canonicalId: 'p_c' }]);
      expect(report.requestsUsed).toBe(1);
    });

    it('corroborates somebody who left by a transfer from the club', async () => {
      await approve('club', 't_north', 11);
      await approve('player', 'p_a', 1);
      provider['/players/squads?team=11'] = [];
      const bravo = { player: { id: 2, name: 'Ben Bravo' } };
      const charlie = { player: { id: 3, name: 'Carl Charlie' } };
      provider['/players/profiles?search=bravo'] = [bravo];
      provider['/players/profiles?search=charlie'] = [charlie];
      provider['/transfers?player=2'] = [history(2, [move(daysAgo(9), 11, 5)])];
      provider['/transfers?player=3'] = [history(3, [move(daysAgo(9), 6, 5)])];

      const report = await suggestPlayers(true);

      expect(report.suggested).toMatchObject([{ canonicalId: 'p_b' }]);
      expect(report.ambiguous).toMatchObject([
        {
          canonicalId: 'p_c',
          evidence: { transferInvolvingObservedClub: false },
        },
      ]);
    });

    it('keeps a rejection when the same pair is found again', async () => {
      await approve('club', 't_north', 11);
      provider['/players/squads?team=11'] = [squad(11, [[1, 'A. Alpha', 9]])];
      await suggestPlayers();
      await mappings.reject({
        entity: 'player',
        canonicalId: 'p_a',
        providerId: '1',
        reviewedBy: 'Test Reviewer',
        note: null,
      });

      const report = await suggestPlayers();

      expect(report.suggested).toEqual([]);
      expect(report.unresolved).toContainEqual(
        expect.objectContaining({
          canonicalId: 'p_a',
          reason: expect.stringContaining('rejected'),
        }),
      );
    });

    it('needs a note to approve what nothing corroborates', async () => {
      await expect(
        mappings.approve({
          entity: 'player',
          canonicalId: 'p_a',
          providerId: '1',
          reviewedBy: 'Test Reviewer',
          note: null,
        }),
      ).rejects.toThrow('note');
    });

    it('refuses a second approval on either side, and unknown ids', async () => {
      await approve('player', 'p_a', 1);

      await expect(approve('player', 'p_a', 2)).rejects.toThrow('already');
      await expect(approve('player', 'p_b', 1)).rejects.toThrow('already');
      await expect(approve('player', 'p_unknown', 3)).rejects.toThrow(
        'No player',
      );
    });

    describe('batch review', () => {
      const batch = async (
        mark: string[],
        options: { dryRun?: boolean; note?: string | null } = {},
      ) => {
        const review = await mappings.reviewClub('t_north');
        const selection = {
          clubId: 't_north',
          selections: review.mappings
            .filter(({ providerId }) => mark.includes(providerId))
            .map(({ playerId, providerId, reviewToken }) => ({
              playerId,
              providerId,
              reviewToken,
              note: options.note ?? null,
            })),
        };
        const run = (reviewedBy = 'Batch Reviewer') =>
          mappings.approveSelections(selection, {
            reviewedBy,
            dryRun: options.dryRun ?? false,
          });

        return { review, run };
      };
      const log = () =>
        dataSource.query(
          `SELECT canonical_id, provider_entity_id, decision, previous_status,
            reviewed_by, review_note, batch_id
          FROM football_identity_mapping_reviews
          WHERE entity_type = 'player' ORDER BY review_id`,
        );

      beforeEach(async () => {
        await approve('club', 't_north', 11);
        provider['/players/squads?team=11'] = [
          squad(11, [
            [1, 'A. Alpha', 9],
            [2, 'B. Bravo', 4],
            [3, 'Ben Bravo', 14],
            [5, 'C. Charlie', 5],
          ]),
        ];
        await suggestPlayers();
      });

      it('reports the open mappings and true totals of a club', async () => {
        const { review } = await batch([]);

        expect(review.mappings).toMatchObject([
          { playerId: 'p_a', providerId: '1', providerShirtNumber: 9 },
          {
            providerId: '2',
            noteRequired: true,
            competingMappings: [{ providerId: '3' }],
          },
          { providerId: '3' },
          { playerId: 'p_c', providerId: '5' },
        ]);
        expect(review.totals).toMatchObject({
          club: { players: 3, approved: 0, awaitingReview: 3 },
          allPlayers: { players: 5, withoutApprovedMapping: 5 },
        });
      });

      it('approves exactly what was selected, and logs it', async () => {
        const { run } = await batch(['1', '5']);
        const { batchId } = await run();

        expect(
          (await mappings.list('player', ['approved'])).map(
            ({ providerId, reviewedBy }) => [providerId, reviewedBy],
          ),
        ).toEqual([
          ['1', 'Batch Reviewer'],
          ['5', 'Batch Reviewer'],
        ]);
        expect(await log()).toMatchObject([
          {
            canonical_id: 'p_a',
            previous_status: 'suggested',
            batch_id: batchId,
          },
          { canonical_id: 'p_c', batch_id: batchId },
        ]);
      });

      it('writes nothing in a dry run', async () => {
        const { run } = await batch(['1'], { dryRun: true });

        expect(await run()).toMatchObject({ accepted: true, approved: 0 });
        expect(await mappings.list('player', ['approved'])).toEqual([]);
        expect(await log()).toEqual([]);
      });

      it('approves none when one is refused', async () => {
        // 2 is ambiguous, and has no note.
        const { run } = await batch(['1', '2']);

        expect(await run()).toMatchObject({ accepted: false, approved: 0 });
        expect(await mappings.list('player', ['approved'])).toEqual([]);
      });

      it('can be repeated, and keeps the first reviewer', async () => {
        const { run } = await batch(['1']);
        await run();

        expect(await run('Somebody Else')).toMatchObject({
          accepted: true,
          approved: 0,
          batchId: null,
        });
        expect(await log()).toHaveLength(1);
        expect(await mappings.list('player', ['approved'])).toMatchObject([
          { reviewedBy: 'Batch Reviewer' },
        ]);
      });

      it('approves once when run twice at the same time', async () => {
        const { run } = await batch(['1']);
        const results = await Promise.all([run('One'), run('Two')]);

        expect(results.map(({ approved }) => approved).toSorted()).toEqual([
          0, 1,
        ]);
        expect(await log()).toHaveLength(1);
      });

      it('refuses a selection once its club mapping is revoked', async () => {
        const { run } = await batch(['1']);
        await mappings.reject({
          entity: 'club',
          canonicalId: 't_north',
          providerId: '11',
          reviewedBy: 'Test Reviewer',
          note: 'Wrong club.',
        });

        expect(await run()).toMatchObject({ accepted: false });
        expect((await batch([])).review.mappings[0]).toMatchObject({
          providerId: '1',
          clubMappingApproved: false,
          noteRequired: true,
          updatedAt: expect.any(Date),
        });
      });

      it('approves only one of two competing batches', async () => {
        const first = await batch(['2'], { note: 'Checked.' });
        const second = await batch(['3'], { note: 'Checked.' });
        const results = await Promise.all([first.run(), second.run()]);

        expect(results.map(({ accepted }) => accepted).toSorted()).toEqual([
          false,
          true,
        ]);
        expect(await mappings.list('player', ['approved'])).toHaveLength(1);
      });

      it('undoes the whole batch when a later write fails', async () => {
        const { run } = await batch(['1', '5']);
        await dataSource.query(
          `ALTER TABLE football_identity_mapping_reviews
          ADD CONSTRAINT itest_fail CHECK (canonical_id <> 'p_c')`,
        );

        try {
          await expect(run()).rejects.toThrow('itest_fail');
        } finally {
          await dataSource.query(
            `ALTER TABLE football_identity_mapping_reviews
            DROP CONSTRAINT itest_fail`,
          );
        }

        expect(await mappings.list('player', ['approved'])).toEqual([]);
        expect(await log()).toEqual([]);
      });

      it('logs a single approval without a batch', async () => {
        await approve('player', 'p_a', 1);
        await approve('player', 'p_a', 1);

        expect(await log()).toMatchObject([
          { previous_status: 'suggested', batch_id: null },
        ]);
      });

      it('does not bring back an approval that was revoked', async () => {
        const { run } = await batch(['1'], { note: 'Checked.' });
        await run();
        await mappings.reject({
          entity: 'player',
          canonicalId: 'p_a',
          providerId: '1',
          reviewedBy: 'Test Reviewer',
          note: 'Wrong player.',
        });

        expect(await run()).toMatchObject({ accepted: false });
        expect(await log()).toMatchObject([
          { decision: 'approved', reviewed_by: 'Batch Reviewer' },
          {
            decision: 'rejected',
            previous_status: 'approved',
            review_note: 'Wrong player.',
          },
        ]);
      });
    });

    it('takes decisions from before the log into it, once', async () => {
      await approve('player', 'p_a', 1);
      await dataSource.query('TRUNCATE football_identity_mapping_reviews');

      await dataSource.query(reviewMigration());
      await dataSource.query(reviewMigration());

      expect(await count('football_identity_mapping_reviews')).toBe(1);

      // As a build without the log would revoke it.
      await dataSource.query(
        `UPDATE football_player_identity_mappings
        SET status = 'rejected', reviewed_by = 'Later', reviewed_at = NOW()`,
      );
      await dataSource.query(reviewMigration());

      expect(
        await dataSource.query(
          `SELECT decision, reviewed_by, review_note
          FROM football_identity_mapping_reviews ORDER BY review_id`,
        ),
      ).toMatchObject([
        { decision: 'approved', reviewed_by: 'Test Reviewer' },
        { decision: 'rejected', reviewed_by: 'Later' },
      ]);
    });

    it('cannot hold an approval without a reviewer, whoever writes it', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO football_player_identity_mappings
            (provider, provider_player_id, player_id, status)
          VALUES ('api-football', '1', 'p_a', 'approved')`,
        ),
      ).rejects.toThrow('check constraint');
    });
  });

  describe('ingestion', () => {
    beforeEach(async () => {
      await approve('player', 'p_a', 1);
      await approve('club', 't_north', 11);
      await approve('club', 't_south', 21);
      provider['/players/profiles?player=1'] = [profile(1, '2003-05-01')];
      provider['/transfers?player=1'] = [
        history(1, [
          move(daysAgo(900), 5, 21, 'Loan'),
          move(daysAgo(40), 21, 11, '€ 10M'),
        ]),
      ];
    });

    it('serves what it stored, under the application ids', async () => {
      const summary = await ingest();

      expect(summary.players).toMatchObject([
        { playerId: 'p_a', outcome: 'ingested' },
      ]);
      // A date of birth, two transfers, a photo and two badges.
      expect(summary.records).toEqual({
        imported: 6,
        updated: 0,
        skipped: 0,
        ambiguous: 0,
        failed: 0,
      });
      expect(summary.requests).toMatchObject({ used: 2, remainingToday: 98 });

      const found = await evidence();

      expect(found.datesOfBirth).toMatchObject([
        {
          source: 'API-Football',
          reference: 'API-Football v3 GET /players/profiles?player=1',
          asOfDate: today,
          playerId: 'p_a',
          dateOfBirth: '2003-05-01',
        },
      ]);
      expect(found.completedTransfers).toMatchObject([
        {
          fromClubId: 't_south',
          toClubId: 't_north',
          completedDate: daysAgo(40),
          type: 'not_stated',
        },
        { fromClubId: null, toClubId: 't_south', type: 'loan' },
      ]);
      // A fee that was paid is no estimate, and images are no evidence.
      expect(found.feeEstimates).toEqual([]);
      expect(JSON.stringify(found)).not.toMatch(/10M|media\.invalid/);
      expect(
        recentTransferFinding(
          citeTransfers(found.completedTransfers, today),
          today,
          365,
          null,
        ).status,
      ).toBe('recent_transfer');
    });

    it('changes nothing when it is repeated', async () => {
      await ingest();
      const before = await evidence();

      expect((await ingest()).records).toEqual({
        imported: 0,
        updated: 0,
        skipped: 6,
        ambiguous: 0,
        failed: 0,
      });
      expect(await evidence()).toEqual(before);
      expect(await count('football_player_transfer_evidence')).toBe(2);
      expect(await count('football_provider_images')).toBe(3);
    });

    it('skips players ingested recently, without a request', async () => {
      await ingest();
      fetchMock.mockClear();

      const summary = await ingest({ minAgeHours: 24 });

      expect(summary.players).toMatchObject([{ outcome: 'skipped' }]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends and writes nothing in a dry run', async () => {
      const summary = await ingest({ dryRun: true });

      expect(summary).toMatchObject({
        players: [{ playerId: 'p_a', outcome: 'planned' }],
        requests: { estimated: 2, used: 0 },
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await count('football_player_birth_evidence')).toBe(0);
      expect(await count('football_provider_requests')).toBe(0);
    });

    it('ingests only approved mappings, and says why not', async () => {
      await mappings.saveCandidates('player', [
        {
          canonicalId: 'p_b',
          providerId: '2',
          providerName: 'B. Bravo',
          corroborated: false,
          evidence: {},
        },
        {
          canonicalId: 'p_c',
          providerId: '3',
          providerName: 'C. Charlie',
          corroborated: true,
          evidence: {},
        },
      ]);

      const { players } = await ingest({ playerIds: ['p_b', 'p_c', 'p_d'] });

      expect(players).toMatchObject([
        { playerId: 'p_b', outcome: 'ambiguous' },
        { playerId: 'p_c', outcome: 'skipped' },
        { playerId: 'p_d', outcome: 'skipped' },
      ]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('invents nothing for missing fields, and keeps them for review', async () => {
      provider['/players/profiles?player=1'] = [profile(1, null)];
      provider['/transfers?player=1'] = [
        history(1, [
          move(null, 5, 11),
          move('0000-00-00', 6, 11),
          move(daysAgo(50), null, null, null),
          move(daysAgo(60), 11, 11),
          move(daysAgo(-30), 11, 21),
          move(daysAgo(70), 21, 11, null),
        ]),
      ];

      const summary = await ingest();

      expect(summary.records).toMatchObject({ ambiguous: 3, failed: 0 });
      expect(summary.issues.map(({ reason }) => reason)).toEqual([
        'the provider gives no date of birth',
        expect.stringContaining('no usable date'),
        expect.stringContaining('no usable date'),
        expect.stringContaining('no identified destination'),
        expect.stringContaining('to itself'),
        expect.stringContaining('not completed yet'),
      ]);
      expect(await count('football_player_transfer_evidence')).toBe(6);

      const found = await evidence();

      expect(found.datesOfBirth).toEqual([]);
      // The latest completed move has no known destination, so none is given.
      expect(found.completedTransfers).toEqual([]);
    });

    it('uses a stored transfer once its club is approved, without a request', async () => {
      provider['/transfers?player=1'] = [
        history(1, [move(daysAgo(40), 11, 99), move(daysAgo(900), 5, 21)]),
      ];
      await mappings.reject({
        entity: 'club',
        canonicalId: 't_south',
        providerId: '21',
        reviewedBy: 'Test Reviewer',
        note: null,
      });

      expect((await ingest()).issues).toContainEqual(
        expect.objectContaining({
          outcome: 'ambiguous',
          reason: expect.stringContaining(
            '(99), which has no approved mapping',
          ),
        }),
      );
      expect((await evidence()).completedTransfers).toEqual([]);

      await approve('club', 't_south', 99);
      fetchMock.mockClear();

      expect((await evidence()).completedTransfers).toMatchObject([
        { toClubId: 't_south', completedDate: daysAgo(40) },
      ]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('withdraws the evidence of a mapping that is revoked', async () => {
      await ingest();
      await mappings.reject({
        entity: 'player',
        canonicalId: 'p_a',
        providerId: '1',
        reviewedBy: 'Test Reviewer',
        note: 'Wrong player.',
      });

      expect(await evidence()).toEqual(noRecruitmentEvidence());
    });

    it('keeps every date of birth the provider gave', async () => {
      await ingest();
      provider['/players/profiles?player=1'] = [profile(1, '2004-05-01')];

      const summary = await ingest();
      const { datesOfBirth } = await evidence();

      expect(summary.records.ambiguous).toBe(1);
      expect(datesOfBirth.map((item) => item.dateOfBirth)).toEqual([
        '2003-05-01',
        '2004-05-01',
      ]);
      // On the same day neither is newer, so the age is not known.
      expect(
        ageFinding(citeDatesOfBirth(datesOfBirth, today), today, null).reason,
      ).toBe('conflicting_evidence');
    });

    it('leaves the age unknown when a configured source disagrees', async () => {
      await ingest();
      const { datesOfBirth } = await new CombinedRecruitmentEvidenceSource([
        new ConfiguredRecruitmentEvidenceSource({
          ...noRecruitmentEvidence(),
          datesOfBirth: [
            dateOfBirth({ playerId: 'p_a', dateOfBirth: '2003-01-05' }),
          ],
        }),
        source,
      ]).findEvidence({ playerIds: ['p_a'], clubIds: [] });

      expect(
        ageFinding(citeDatesOfBirth(datesOfBirth, today), today, null).reason,
      ).toBe('conflicting_evidence');
    });

    it('stops using a transfer the provider no longer lists', async () => {
      await ingest();
      provider['/transfers?player=1'] = [
        history(1, [move(daysAgo(900), 5, 21, 'Loan')]),
      ];

      const summary = await ingest();

      expect(summary.records.updated).toBe(1);
      expect(await count('football_player_transfer_evidence')).toBe(2);
      expect((await evidence()).completedTransfers).toHaveLength(1);
    });

    it('keeps stored transfers when the provider suddenly lists none', async () => {
      await ingest();
      provider['/transfers?player=1'] = [];

      expect((await ingest()).issues).toContainEqual(
        expect.objectContaining({
          outcome: 'ambiguous',
          reason: expect.stringContaining('2 are stored and were kept'),
        }),
      );
      expect((await evidence()).completedTransfers).toHaveLength(2);
    });

    describe('withheld transfers', () => {
      const store = (transfers: unknown[], id = 1) => {
        provider[`/players/profiles?player=${id}`] = [profile(id, null)];
        provider[`/transfers?player=${id}`] = [history(id, transfers)];
      };

      const withheld = (
        fromClubId: string | null,
        toClubId: string | null,
        completedDate: string | null,
        playerId = 'p_a',
      ) => ({
        recordId: expect.stringMatching(/^api-football:transfer:\d+$/),
        source: 'API-Football',
        playerId,
        fromClubId,
        toClubId,
        completedDate,
      });

      const finding = async () => {
        const { completedTransfers, withheldTransfers } = await evidence();
        const cited = citeTransfers(completedTransfers, today);

        return recentTransferFinding(
          cited,
          today,
          365,
          unidentifiedTransferGap(cited, withheldTransfers),
        );
      };

      it('withholds all of them while the latest goes to an unmapped club', async () => {
        store([move(daysAgo(400), 21, 11), move(daysAgo(40), 11, 99)]);
        await ingest();

        const found = await evidence();

        expect(found.completedTransfers).toEqual([]);
        expect(found.withheldTransfers).toEqual([
          withheld('t_north', null, daysAgo(40)),
          withheld('t_south', 't_north', daysAgo(400)),
        ]);
        expect(await finding()).toEqual({
          status: 'unknown',
          reason: 'later_transfer_unidentified',
        });
      });

      it('gives them once the club is approved, and withholds them again when it is revoked', async () => {
        store([move(daysAgo(400), 5, 11), move(daysAgo(40), 11, 21)]);
        await ingest();

        expect((await evidence()).completedTransfers).toHaveLength(2);
        expect((await evidence()).withheldTransfers).toEqual([]);

        await mappings.reject({
          entity: 'club',
          canonicalId: 't_south',
          providerId: '21',
          reviewedBy: 'Test Reviewer',
          note: 'Wrong club.',
        });

        const found = await evidence();

        expect(found.completedTransfers).toEqual([]);
        expect(found.withheldTransfers).toEqual([
          withheld('t_north', null, daysAgo(40)),
          withheld(null, 't_north', daysAgo(400)),
        ]);
      });

      it('withholds an earlier transfer to an unmapped club by itself', async () => {
        store([move(daysAgo(400), 5, 99), move(daysAgo(40), 99, 11)]);
        await ingest();

        const found = await evidence();

        expect(found.completedTransfers).toMatchObject([
          { fromClubId: null, toClubId: 't_north', completedDate: daysAgo(40) },
        ]);
        expect(found.withheldTransfers).toEqual([
          withheld(null, null, daysAgo(400)),
        ]);
        expect((await finding()).status).toBe('recent_transfer');
      });

      it('withholds both when one of the latest day goes to an unmapped club', async () => {
        store([move(daysAgo(40), 21, 11), move(daysAgo(40), 11, 99)]);
        await ingest();

        const found = await evidence();

        expect(found.completedTransfers).toEqual([]);
        expect(found.withheldTransfers).toEqual([
          withheld('t_south', 't_north', daysAgo(40)),
          withheld('t_north', null, daysAgo(40)),
        ]);
      });

      it('withholds undated transfers, last and without a date, and gives the dated', async () => {
        store([
          move(null, 21, 11),
          move('0000-00-00', 11, 21),
          move('2026-02-30', 11, 99),
          move(daysAgo(400), 5, 99),
          move(daysAgo(40), 21, 11),
        ]);
        await ingest();

        const found = await evidence();

        expect(found.completedTransfers).toMatchObject([
          { toClubId: 't_north', completedDate: daysAgo(40) },
        ]);
        expect(found.withheldTransfers).toEqual([
          withheld(null, null, daysAgo(400)),
          withheld('t_south', 't_north', null),
          withheld('t_north', 't_south', null),
          withheld('t_north', null, null),
        ]);
        // Without a date none is known to be later.
        expect(await finding()).toEqual({
          status: 'recent_transfer',
          reason: null,
        });
      });

      it('holds an undated transfer when there is no other', async () => {
        store([move(null, 21, 11)]);
        await ingest();

        const found = await evidence();

        expect(found.completedTransfers).toEqual([]);
        expect(found.withheldTransfers).toEqual([
          withheld('t_south', 't_north', null),
        ]);
        expect((await finding()).status).toBe('unknown');
      });

      it('leaves out what is withdrawn, not completed yet or no move', async () => {
        store([
          move(null, 5, 21),
          move(daysAgo(20), 11, 99),
          move(daysAgo(40), 21, 11),
        ]);
        await ingest();
        expect((await evidence()).withheldTransfers).toHaveLength(3);

        // The first two are no longer listed.
        store([
          move(daysAgo(40), 21, 11),
          move(daysAgo(-30), 11, 99),
          move(daysAgo(10), 99, 99),
          move(null, 99, 99),
        ]);
        await ingest();

        const found = await evidence();

        expect(await count('football_player_transfer_evidence')).toBe(6);
        expect(found.completedTransfers).toMatchObject([
          { toClubId: 't_north', completedDate: daysAgo(40) },
        ]);
        expect(found.withheldTransfers).toEqual([]);
      });

      it('withholds nothing of one player because of another', async () => {
        await approve('player', 'p_b', 2);
        store([move(daysAgo(40), 21, 11)]);
        store([move(daysAgo(20), 11, 99), move(null, 21, 11)], 2);
        await ingest();

        const both = await evidence(['p_a', 'p_b']);

        expect(both.completedTransfers).toMatchObject([{ playerId: 'p_a' }]);
        expect(both.withheldTransfers).toEqual([
          withheld('t_north', null, daysAgo(20), 'p_b'),
          withheld('t_south', 't_north', null, 'p_b'),
        ]);
        expect((await evidence(['p_a'])).withheldTransfers).toEqual([]);
      });
    });
  });

  describe('provider failures and budget', () => {
    beforeEach(async () => {
      await approve('player', 'p_a', 1);
      await approve('player', 'p_b', 2);

      for (const id of [1, 2]) {
        provider[`/players/profiles?player=${id}`] = [
          profile(id, '2003-05-01'),
        ];
        provider[`/transfers?player=${id}`] = [history(id, [])];
      }
    });

    it('keeps what succeeded, goes on, and tries the failed player again', async () => {
      provider['/transfers?player=1'] = () =>
        new Response(null, { status: 500 });

      const summary = await ingest();

      expect(summary.players).toMatchObject([
        { playerId: 'p_a', outcome: 'failed' },
        { playerId: 'p_b', outcome: 'ingested' },
      ]);
      expect(summary.records.failed).toBe(1);
      // Three attempts at the failing request, and three other requests.
      expect(summary.requests.used).toBe(6);
      expect((await evidence()).datesOfBirth).toHaveLength(1);

      const next = await ingest({ minAgeHours: 24, dryRun: true });

      expect(next.players).toMatchObject([
        { playerId: 'p_b', outcome: 'skipped' },
        { playerId: 'p_a', outcome: 'planned' },
      ]);
    });

    it('stops at the daily limit of the provider', async () => {
      provider['/players/profiles?player=1'] = () =>
        Response.json({ ...body([]), errors: { requests: 'Limit reached' } });

      const summary = await ingest();

      expect(summary.players).toMatchObject([
        { playerId: 'p_a', outcome: 'failed' },
        { playerId: 'p_b', outcome: 'not_attempted' },
      ]);
      expect(summary.stoppedEarly).toContain('daily limit');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('starts no player the run cannot finish', async () => {
      const summary = await ingest({ allowance: new RequestAllowance(3) });

      expect(summary.players).toMatchObject([
        { outcome: 'ingested' },
        { outcome: 'not_attempted' },
      ]);
      expect(summary.requests.used).toBe(2);
    });

    it('shares the daily budget between separate runs', async () => {
      await ingest({ limit: 1 }, 3);

      const second = await ingest({ limit: 1 }, 3);

      expect(second.stoppedEarly).toContain('3 requests in 24 hours');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(await count('football_provider_requests')).toBe(3);
    });

    it('never exceeds the budget with concurrent processes', async () => {
      const { budget } = services(4);
      const results = await Promise.allSettled(
        Array.from({ length: 9 }, () => budget.reserve('/test')),
      );

      expect(
        results.filter(({ status }) => status === 'fulfilled'),
      ).toHaveLength(4);
      expect(await budget.remaining()).toBe(0);
    });

    it('frees the budget 24 hours after a request', async () => {
      const { budget } = services(1);
      await budget.reserve('/test');
      await dataSource.query(
        `UPDATE football_provider_requests
        SET requested_at = NOW() - INTERVAL '25 hours'`,
      );

      expect(await budget.remaining()).toBe(1);
      await expect(budget.reserve('/test')).resolves.toBeUndefined();
    });
  });
});
