import { describe, expect, it } from 'vitest';
import { envValidationSchema } from '../../config/env.validation.js';
import { enabledUnlessFalse } from './transfer-analysis.module.js';

const REQUIRED_ENV = {
  DB_HOST: 'localhost',
  DB_NAME: 'db',
  DB_USER: 'user',
  DB_PASSWORD: 'password',
  DOCUMENT_INGESTION_QUEUE_URL: 'https://sqs.example.com/documents',
  AGENT_EXECUTION_QUEUE_URL: 'https://sqs.example.com/agent',
};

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
