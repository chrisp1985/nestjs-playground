import {
  closedObject,
  list,
  text,
  type JsonSchema,
} from '../transfer-analysis-draft.schema.js';
import type {
  CitedText,
  NarrativeDraft,
  PlayerNarrativeDraft,
} from './recommendation-narrative.validation.js';

/*
 * Structured output format of the explanation phase. Within the same provider
 * limits as TRANSFER_ANALYSIS_DRAFT_SCHEMA; the runtime validation stays
 * authoritative.
 */

const citedText: Record<keyof CitedText, JsonSchema> = {
  text,
  evidence: list(text, 1),
};

const cited: JsonSchema = { $ref: '#/$defs/citedText' };

const player: Record<keyof PlayerNarrativeDraft, JsonSchema> = {
  playerId: text,
  explanation: cited,
  strengths: list(cited, 1),
  risks: list(cited),
  uncertainties: list(cited),
};

const draft: Record<keyof NarrativeDraft, JsonSchema> = {
  executiveSummary: cited,
  players: list(closedObject(player), 1),
};

export const RECOMMENDATION_NARRATIVE_SCHEMA: JsonSchema = {
  ...closedObject(draft),
  $defs: { citedText: closedObject(citedText) },
};
