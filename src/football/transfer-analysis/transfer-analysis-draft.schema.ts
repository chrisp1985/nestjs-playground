import { CANDIDATE_METRIC_IDS } from '../recruitment/candidate-metrics.js';
import { OBSERVED_POSITIONS } from '../squad/position-mapping.js';
import { TEAM_TACTICAL_METRIC_IDS } from '../tactics/team-tactical-metrics.js';
import type {
  DraftObservation,
  DraftSquadNeed,
  DraftTacticalAssessment,
  EvidenceReference,
  TransferAnalysisDraft,
} from './transfer-analysis-draft.dto.js';
import {
  ASSESSMENT_STATUSES,
  PRIORITIES,
  TEAM_METRIC_MEASURES,
} from './transfer-analysis.dto.js';
import { POSITIONS_OR_UNKNOWN } from './transfer-analysis.validation.js';

/*
 * JSON Schema of TransferAnalysisDraft, sent to Anthropic as the structured
 * output format (output_config.format) of the transfer analysis agent. It
 * constrains the shape of the final answer only: tool calls are unaffected.
 *
 * It uses only what Anthropic's structured outputs support: every object
 * lists all of its keys as required, with additionalProperties false; unions
 * use anyOf; minItems is 0 or 1; there are no maxItems, length or numeric
 * bounds. Metric ids are enums taken from the metric catalogues. Everything
 * the schema cannot express (list sizes, uniqueness, measure-to-method rules,
 * cross-field rules) is enforced by transfer-analysis-draft.validation.ts,
 * which also checks the metric ids again, and references are still verified
 * against the run's evidence. The schema reduces malformed drafts; it is not a
 * substitute for validation.
 *
 * Kept in step with the DTO by the `satisfies` key lists below and by
 * transfer-analysis-draft.schema.spec.ts.
 */

export type JsonSchema = Record<string, unknown>;

/** An object whose keys are all required and no others allowed. */
export function closedObject<Key extends string>(
  properties: Record<Key, JsonSchema>,
): JsonSchema {
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

export const text = { type: 'string' } as const;

export function list(items: JsonSchema, minItems: 0 | 1 = 0): JsonSchema {
  return minItems === 0
    ? { type: 'array', items }
    : { type: 'array', items, minItems };
}

function stringEnum(values: readonly string[]): JsonSchema {
  return { type: 'string', enum: [...values] };
}

type ReferenceProperties<Kind extends EvidenceReference['kind']> = Record<
  keyof Extract<EvidenceReference, { kind: Kind }>,
  JsonSchema
>;

const teamMetricReference: ReferenceProperties<'team_metric'> = {
  kind: { type: 'string', const: 'team_metric' },
  /** `category.metric`, from the team metric catalogue. */
  metric: stringEnum(TEAM_TACTICAL_METRIC_IDS),
  measure: stringEnum(TEAM_METRIC_MEASURES),
};

const formationReference: ReferenceProperties<'formation'> = {
  kind: { type: 'string', const: 'formation' },
  formation: text,
};

const positionUsageReference: ReferenceProperties<'position_usage'> = {
  kind: { type: 'string', const: 'position_usage' },
  position: stringEnum(POSITIONS_OR_UNKNOWN),
};

const playerMetricReference: ReferenceProperties<'player_metric'> = {
  kind: { type: 'string', const: 'player_metric' },
  playerId: text,
  /** From the candidate metric catalogue. */
  metric: stringEnum(CANDIDATE_METRIC_IDS),
};

const observation: Record<keyof DraftObservation, JsonSchema> = {
  statement: text,
  evidence: list({ $ref: '#/$defs/evidenceReference' }, 1),
};

const tacticalAssessment: Record<keyof DraftTacticalAssessment, JsonSchema> = {
  status: stringEnum(ASSESSMENT_STATUSES),
  summary: text,
  characteristics: list({ $ref: '#/$defs/observation' }),
  limitations: list({ $ref: '#/$defs/observation' }),
};

const squadNeed: Record<keyof DraftSquadNeed, JsonSchema> = {
  position: stringEnum(OBSERVED_POSITIONS),
  priority: stringEnum(PRIORITIES),
  rationale: text,
  roleDescription: text,
  evidence: list({ $ref: '#/$defs/evidenceReference' }, 1),
};

const draft: Record<keyof TransferAnalysisDraft, JsonSchema> = {
  tacticalAssessment: closedObject(tacticalAssessment),
  squadNeeds: list(closedObject(squadNeed)),
  missingEvidence: list(text),
};

export const TRANSFER_ANALYSIS_DRAFT_SCHEMA: JsonSchema = {
  ...closedObject(draft),
  $defs: {
    evidenceReference: {
      anyOf: [
        closedObject(teamMetricReference),
        closedObject(formationReference),
        closedObject(positionUsageReference),
        closedObject(playerMetricReference),
      ],
    },
    observation: closedObject(observation),
  },
};
