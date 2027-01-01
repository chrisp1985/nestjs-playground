import { describe, expect, it } from 'vitest';
import { apiFootballEnvValidationSchema } from '../../config/env.validation.js';
import {
  ApiFootballArgsError,
  parseDiagnosticArgs,
  parseIngestionArgs,
  parseMappingArgs,
} from './api-football.args.js';

describe('parseIngestionArgs', () => {
  it('has a small default run', () => {
    expect(parseIngestionArgs([])).toEqual({
      dryRun: false,
      playerIds: null,
      limit: 5,
      maxRequests: 20,
      minAgeHours: 24,
    });
  });

  it('reads every option', () => {
    expect(
      parseIngestionArgs(
        '--dry-run --player p_1 --player p_2 --player p_1 --limit 2 --max-requests 9 --min-age-hours 0'.split(
          ' ',
        ),
      ),
    ).toEqual({
      dryRun: true,
      playerIds: ['p_1', 'p_2'],
      limit: 2,
      maxRequests: 9,
      minAgeHours: 0,
    });
    expect(parseIngestionArgs(['--help'])).toBeNull();
  });

  it.each([
    ['--limit', '0'],
    ['--limit', '1.5'],
    ['--max-requests', '101'],
    ['--player', ' '],
    ['--unknown', '1'],
  ])('rejects %s %s', (...argv) => {
    expect(() => parseIngestionArgs(argv)).toThrow(ApiFootballArgsError);
  });
});

describe('parseDiagnosticArgs', () => {
  const club = ['--club', 't_1'];
  const season = ['--season', '2025'];

  it('takes one club and season, and 6 requests', () => {
    expect(parseDiagnosticArgs([...club, ...season])).toEqual({
      mode: 'listings',
      clubId: 't_1',
      season: 2025,
      providerPlayerId: null,
      maxRequests: 6,
      dryRun: false,
    });
    expect(
      parseDiagnosticArgs([...club, ...season, '--provider-player', '7']),
    ).toMatchObject({ providerPlayerId: 7 });
    expect(parseDiagnosticArgs(['--help'])).toBeNull();
  });

  it('holds profiles to 3 requests', () => {
    const profiles = [...club, ...season, '--profiles'];

    expect(parseDiagnosticArgs(profiles)).toEqual({
      mode: 'profiles',
      clubId: 't_1',
      season: 2025,
      maxRequests: 3,
      dryRun: false,
    });
    expect(() =>
      parseDiagnosticArgs([...profiles, '--max-requests', '4']),
    ).toThrow(ApiFootballArgsError);
  });

  it('holds a squad to one request', () => {
    expect(parseDiagnosticArgs([...club, '--squad'])).toEqual({
      mode: 'squad',
      clubId: 't_1',
      maxRequests: 1,
      dryRun: false,
    });
  });

  it.each([
    [club],
    [season],
    [[...club, '--club', 't_2', ...season]],
    [[...club, '--season', '25']],
    [[...club, ...season, '--squad']],
    [[...club, '--squad', '--max-requests', '2']],
    [[...club, '--squad', '--profiles']],
    [[...club, '--profiles']],
    [[...club, ...season, '--profiles', '--provider-player', '7']],
    [[...club, ...season, '--provider-player', 'x']],
    [[...club, ...season, '--max-requests', '11']],
    [[...club, ...season, '--max-requests', '0']],
  ])('rejects %j', (argv) => {
    expect(() => parseDiagnosticArgs(argv)).toThrow(ApiFootballArgsError);
  });
});

describe('parseMappingArgs', () => {
  const approve = [
    'approve',
    '--type',
    'player',
    '--id',
    'p_1',
    '--provider-id',
    '7',
  ];

  it('needs a reviewer to approve', () => {
    expect(() => parseMappingArgs(approve)).toThrow('--reviewed-by');
    expect(parseMappingArgs([...approve, '--reviewed-by', 'Sam'])).toEqual({
      command: 'approve',
      entity: 'player',
      canonicalId: 'p_1',
      providerId: '7',
      reviewedBy: 'Sam',
      note: null,
    });
  });

  it('reads the batch review commands', () => {
    expect(
      parseMappingArgs(['review', '--club', 't_1', '--out', 'x.json']),
    ).toEqual({ command: 'review', clubId: 't_1', out: 'x.json' });
    expect(
      parseMappingArgs(
        'approve-batch --file x.json --reviewed-by Sam --dry-run'.split(' '),
      ),
    ).toEqual({
      command: 'approve-batch',
      file: 'x.json',
      reviewedBy: 'Sam',
      dryRun: true,
    });
  });

  it('needs clubs or players to suggest for', () => {
    expect(() => parseMappingArgs(['suggest-players'])).toThrow(
      '--club or --player',
    );
  });

  it.each([
    [[]],
    [['approve-all']],
    [['review', '--club', 't_1']],
    [['review', '--club', 't_1', '--club', 't_2', '--out', 'x.json']],
    [['approve-batch', '--file', 'x.json']],
    [['approve-batch', '--file', 'x.json', '--reviewed-by', ' ']],
    [['approve-batch', '--reviewed-by', 'Sam']],
    [['list', '--type', 'league']],
    [['reject', '--type', 'club', '--id', 't_1', '--provider-id', 'x']],
  ])('rejects %j', (argv) => {
    expect(() => parseMappingArgs(argv)).toThrow(ApiFootballArgsError);
  });
});

describe('apiFootballEnvValidationSchema', () => {
  const env = {
    DB_HOST: 'localhost',
    DB_NAME: 'db',
    DB_USER: 'user',
    DB_PASSWORD: 'password',
  };

  it('needs no key, and allows 100 requests a day', () => {
    const { error, value } = apiFootballEnvValidationSchema.validate(env);

    expect(error).toBeUndefined();
    expect(value.API_FOOTBALL_DAILY_REQUEST_LIMIT).toBe(100);
  });

  it.each([
    { API_FOOTBALL_DAILY_REQUEST_LIMIT: '101' },
    { API_FOOTBALL_BASE_URL: 'http://football.invalid' },
  ])('rejects %j', (extra) => {
    expect(
      apiFootballEnvValidationSchema.validate({ ...env, ...extra }).error,
    ).toBeDefined();
  });
});
