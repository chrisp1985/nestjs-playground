import Joi from 'joi';
import {
  DEFAULT_API_FOOTBALL_BASE_URL,
  DEFAULT_API_FOOTBALL_DAILY_REQUEST_LIMIT,
  DEFAULT_API_FOOTBALL_MIN_INTERVAL_MS,
  DEFAULT_API_FOOTBALL_TIMEOUT_MS,
  MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT,
} from '../football/api-football/api-football.limits.js';

// Checked once at startup: the app refuses to boot if a required variable is
// missing or malformed, rather than failing on first use.
export const databaseEnvValidationKeys = {
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().port().default(5432),
  DB_NAME: Joi.string().required(),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
};

export const envValidationSchema = Joi.object({
  PORT: Joi.number().port().default(8082),
  ...databaseEnvValidationKeys,
  CORS_ORIGIN: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:5173'),
  DOCUMENT_INGESTION_QUEUE_URL: Joi.string()
    .uri({ scheme: ['https'] })
    .required(),
  AGENT_EXECUTION_QUEUE_URL: Joi.string()
    .uri({ scheme: ['https'] })
    .required(),
  // Anthropic structured outputs for the transfer analysis draft.
  TRANSFER_ANALYSIS_STRUCTURED_OUTPUT: Joi.boolean().default(true),
  // Anthropic automatic prompt caching (5-minute lifetime) for the transfer
  // analysis agent's LLM calls.
  TRANSFER_ANALYSIS_PROMPT_CACHING: Joi.boolean().default(true),
  // Players pooled for each recruitment role; 50 is the search's own limit.
  TRANSFER_ANALYSIS_POOL_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(50)
    .default(50),
  // Whether an LLM explains the final list; otherwise the application does.
  TRANSFER_ANALYSIS_NARRATIVE: Joi.boolean().default(true),
  // JSON file of sourced recruitment evidence (fee estimates, rivalries and
  // so on). Without it, feasibility evidence is reported as unknown.
  RECRUITMENT_EVIDENCE_FILE: Joi.string().allow('').optional(),
  // JSON file of configured club recruitment profiles. Clubs without one are
  // ranked without any preference.
  RECRUITMENT_PROFILES_FILE: Joi.string().allow('').optional(),
});

// Standalone football ingestion needs the database and PitchAPI only, not the
// HTTP server's queues.
export const footballIngestionEnvValidationSchema = Joi.object({
  ...databaseEnvValidationKeys,
  PITCH_API_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  PITCH_API_KEY: Joi.string().required(),
});

// The API-Football commands need the database. The key is optional even here:
// reviewing mappings and dry runs work without it. The HTTP application does
// not use any of these.
export const apiFootballEnvValidationSchema = Joi.object({
  ...databaseEnvValidationKeys,
  API_FOOTBALL_API_KEY: Joi.string().allow('').optional(),
  API_FOOTBALL_BASE_URL: Joi.string()
    .uri({ scheme: ['https'] })
    .default(DEFAULT_API_FOOTBALL_BASE_URL),
  API_FOOTBALL_DAILY_REQUEST_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT)
    .default(DEFAULT_API_FOOTBALL_DAILY_REQUEST_LIMIT),
  API_FOOTBALL_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(60_000)
    .default(DEFAULT_API_FOOTBALL_TIMEOUT_MS),
  API_FOOTBALL_MIN_INTERVAL_MS: Joi.number()
    .integer()
    .min(0)
    .max(60_000)
    .default(DEFAULT_API_FOOTBALL_MIN_INTERVAL_MS),
});
