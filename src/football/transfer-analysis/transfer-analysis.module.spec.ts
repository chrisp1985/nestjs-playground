import { describe, expect, it } from 'vitest';
import { envValidationSchema } from '../../config/env.validation.js';
import { ApiFootballClient } from '../api-football/api-football.client.js';
import { ApiFootballModule } from '../api-football/api-football.module.js';
import { FootballModule } from '../football.module.js';
import { FootballCompetitiveContextModule } from '../league-results/football-competitive-context.module.js';
import { PitchApiClient } from '../providers/pitch-api.client.js';
import { ApiFootballRecruitmentEvidenceSource } from './recruitment-evidence/api-football-recruitment-evidence.source.js';
import {
  enabledUnlessFalse,
  TransferAnalysisModule,
} from './transfer-analysis.module.js';

const REQUIRED_ENV = {
  DB_HOST: 'localhost',
  DB_NAME: 'db',
  DB_USER: 'user',
  DB_PASSWORD: 'password',
  DOCUMENT_INGESTION_QUEUE_URL: 'https://sqs.example.com/documents',
  AGENT_EXECUTION_QUEUE_URL: 'https://sqs.example.com/agent',
};

describe('TransferAnalysisModule', () => {
  /** Every module reachable through static imports. */
  function reachable(module: object, seen = new Set<object>()): Set<object> {
    if (!seen.has(module)) {
      seen.add(module);

      for (const imported of Reflect.getMetadata('imports', module) ?? []) {
        if (typeof imported === 'function') {
          reachable(imported, seen);
        }
      }
    }

    return seen;
  }

  it('reuses the read-only competitive context, never PitchAPI ingestion', () => {
    const modules = reachable(TransferAnalysisModule);
    const providers = [...modules].flatMap(
      (module) => Reflect.getMetadata('providers', module) ?? [],
    );

    expect(modules).toContain(FootballCompetitiveContextModule);
    expect(modules).not.toContain(FootballModule);
    expect(providers).not.toContain(PitchApiClient);
  });

  it('reads stored API-Football evidence, and cannot send a request', () => {
    const modules = reachable(TransferAnalysisModule);
    const providers = [...modules].flatMap(
      (module) => Reflect.getMetadata('providers', module) ?? [],
    );

    expect(providers).toContain(ApiFootballRecruitmentEvidenceSource);
    expect(modules).not.toContain(ApiFootballModule);
    expect(providers).not.toContain(ApiFootballClient);
  });
});

describe('recruitment evidence and profile files', () => {
  it('are optional, and may be left empty', () => {
    for (const env of [
      {},
      { RECRUITMENT_EVIDENCE_FILE: '', RECRUITMENT_PROFILES_FILE: '' },
    ]) {
      expect(
        envValidationSchema.validate({ ...REQUIRED_ENV, ...env }).error,
      ).toBeUndefined();
    }
  });
});

describe('recruitment pool limit and narrative', () => {
  const validate = (env: Record<string, unknown>) =>
    envValidationSchema.validate({ ...REQUIRED_ENV, ...env });

  it('pools up to 50 players and explains with the LLM by default', () => {
    expect(validate({}).value).toMatchObject({
      TRANSFER_ANALYSIS_POOL_LIMIT: 50,
      TRANSFER_ANALYSIS_NARRATIVE: true,
    });
  });

  it.each(['0', '51', '2.5', 'many'])('rejects a pool limit of %s', (limit) => {
    expect(
      validate({ TRANSFER_ANALYSIS_POOL_LIMIT: limit }).error?.message,
    ).toContain('TRANSFER_ANALYSIS_POOL_LIMIT');
  });
});

describe('transfer analysis switches', () => {
  it.each([
    [undefined, true],
    [true, true],
    ['true', true],
    [false, false],
    ['false', false],
    [' FALSE ', false],
  ])('treats %j as %s', (value, expected) => {
    expect(enabledUnlessFalse(value)).toBe(expected);
  });

  it('turns prompt caching on unless the environment turns it off', () => {
    const defaults = envValidationSchema.validate(REQUIRED_ENV);
    const off = envValidationSchema.validate({
      ...REQUIRED_ENV,
      TRANSFER_ANALYSIS_PROMPT_CACHING: 'false',
    });

    expect(defaults.error).toBeUndefined();
    expect(defaults.value.TRANSFER_ANALYSIS_PROMPT_CACHING).toBe(true);
    expect(off.error).toBeUndefined();
    expect(off.value.TRANSFER_ANALYSIS_PROMPT_CACHING).toBe(false);
    expect(enabledUnlessFalse(off.value.TRANSFER_ANALYSIS_PROMPT_CACHING)).toBe(
      false,
    );
  });
});
