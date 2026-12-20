import { findCandidateMetric } from '../recruitment/candidate-metrics.js';
import {
  oneOf,
  requiredId,
} from '../recruitment/transfer-candidate.validation.js';
import { OBSERVED_POSITIONS } from '../squad/position-mapping.js';
import {
  DRAFT_CANDIDATE_LIMITS,
  draftCandidateLimit,
  type DraftCandidate,
  type DraftObservation,
  type DraftSquadNeed,
  type DraftTacticalAssessment,
  type EvidenceReference,
  type TransferAnalysisDraft,
} from './transfer-analysis-draft.dto.js';
import {
  ASSESSMENT_STATUSES,
  PRIORITIES,
  type TransferAnalysisCriteria,
} from './transfer-analysis.dto.js';
import {
  EVIDENCE_KINDS,
  exactObject,
  list,
  POSITIONS_OR_UNKNOWN,
  recruitmentRole,
  teamMetricReference,
  text,
  textList,
  TRANSFER_ANALYSIS_LIMITS,
  unique,
} from './transfer-analysis.validation.js';

/*
 * Runtime validation of the draft an LLM returned for a request. As for the
 * final result, every field is type-checked and bounded, unknown fields are
 * rejected at every level, and the problems found are reported together.
 * Unknown fields include everything the application supplies (scores,
 * weights, ranks, confidence, statistics, evidence values): a draft carrying
 * any of them is rejected, not stripped.
 *
 * STRUCTURE ONLY. A valid draft may still name players, formations or metrics
 * that no tool returned: transfer-analysis.evidence.ts resolves references
 * against the run's retained evidence.
 *
 * A candidate for a position without a scoring profile (goalkeeper) is
 * structurally valid: the scorer reports it as unsupported_position, so it
 * costs one candidate rather than the whole run.
 */

/** The parts of the request a draft must respect. */
export type DraftCriteria = Pick<
  TransferAnalysisCriteria,
  'recommendationCount' | 'positions'
>;

export class InvalidTransferAnalysisDraftError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid transfer analysis draft: ${issues.join('; ')}`);
    this.name = 'InvalidTransferAnalysisDraftError';
  }
}

/** Decodes the LLM's final message, which must be bare JSON, and validates it. */
export function decodeTransferAnalysisDraft(
  response: string,
  criteria: DraftCriteria,
): TransferAnalysisDraft {
  let decoded: unknown;

  try {
    decoded = JSON.parse(response);
  } catch {
    throw new InvalidTransferAnalysisDraftError(['draft is not valid JSON']);
  }

  return parseTransferAnalysisDraft(decoded, criteria);
}

const DRAFT_FIELDS = [
  'executiveSummary',
  'tacticalAssessment',
  'squadNeeds',
  'candidates',
  'shortfallReason',
  'missingEvidence',
] as const satisfies readonly (keyof TransferAnalysisDraft)[];

export function parseTransferAnalysisDraft(
  input: unknown,
  criteria: DraftCriteria,
): TransferAnalysisDraft {
  const issues: string[] = [];
  const draft = exactObject(input, 'draft', DRAFT_FIELDS, issues);

  if (!draft) {
    throw new InvalidTransferAnalysisDraftError(issues);
  }

  const executiveSummary = text(
    draft.executiveSummary,
    'executiveSummary',
    issues,
  );
  const tacticalAssessment = tactical(
    draft.tacticalAssessment,
    'tacticalAssessment',
    issues,
  );
  const squadNeeds = list(
    draft.squadNeeds,
    'squadNeeds',
    0,
    OBSERVED_POSITIONS.length,
    issues,
    squadNeed,
  );
  const candidates = list(
    draft.candidates,
    'candidates',
    0,
    draftCandidateLimit(criteria.recommendationCount),
    issues,
    candidate,
  );
  let shortfallReason =
    draft.shortfallReason === null
      ? null
      : text(draft.shortfallReason, 'shortfallReason', issues);
  const missingEvidence = textList(
    draft.missingEvidence,
    'missingEvidence',
    0,
    issues,
  );

  if (squadNeeds) {
    checkSquadNeeds(squadNeeds, criteria, issues);
  }

  if (candidates) {
    checkCandidates(candidates, squadNeeds, criteria, issues);

    const enough = candidates.length >= criteria.recommendationCount;

    if (!enough && draft.shortfallReason === null) {
      issues.push(
        `shortfallReason must explain why only ${candidates.length} candidates are proposed for ${criteria.recommendationCount} requested recommendations`,
      );
    }

    // A reason given alongside enough candidates is redundant, not wrong:
    // it is dropped rather than failing the run. Its type is still checked
    // above, so a malformed value is rejected. Any shortfall the report shows
    // is derived later from the candidates that pass verification and scoring.
    if (enough) {
      shortfallReason = null;
    }

    if (candidates.length === 0 && missingEvidence?.length === 0) {
      issues.push(
        'missingEvidence must not be empty when no candidate is proposed',
      );
    }
  }

  if (
    issues.length > 0 ||
    executiveSummary === null ||
    !tacticalAssessment ||
    !squadNeeds ||
    !candidates ||
    !missingEvidence
  ) {
    throw new InvalidTransferAnalysisDraftError(
      issues.length ? issues : ['draft is invalid'],
    );
  }

  return {
    executiveSummary,
    tacticalAssessment,
    squadNeeds,
    candidates,
    shortfallReason,
    missingEvidence,
  };
}

// --- Cross-field rules -------------------------------------------------------

function checkSquadNeeds(
  squadNeeds: readonly DraftSquadNeed[],
  criteria: DraftCriteria,
  issues: string[],
): void {
  unique(
    squadNeeds.map((need) => need.position),
    'squadNeeds',
    'position',
    issues,
  );

  squadNeeds.forEach((need, index) => {
    if (criteria.positions && !criteria.positions.includes(need.position)) {
      issues.push(
        `squadNeeds[${index}].position "${need.position}" is outside the requested positions`,
      );
    }
  });
}

function checkCandidates(
  candidates: readonly DraftCandidate[],
  squadNeeds: readonly DraftSquadNeed[] | null,
  criteria: DraftCriteria,
  issues: string[],
): void {
  unique(
    candidates.map((item) => item.playerId),
    'candidates',
    'playerId',
    issues,
  );

  candidates.forEach(({ role }, index) => {
    const field = `candidates[${index}].role.position "${role.position}"`;

    if (
      squadNeeds &&
      !squadNeeds.some((need) => need.position === role.position)
    ) {
      issues.push(`${field} is not an identified squad need`);
    }

    if (criteria.positions && !criteria.positions.includes(role.position)) {
      issues.push(`${field} is outside the requested positions`);
    }
  });
}

// --- Tactical assessment and squad needs -------------------------------------

function tactical(
  value: unknown,
  field: string,
  issues: string[],
): DraftTacticalAssessment | null {
  const record = exactObject(
    value,
    field,
    ['status', 'summary', 'characteristics', 'limitations'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const status = oneOf(
    record.status,
    `${field}.status`,
    ASSESSMENT_STATUSES,
    issues,
  );
  const summary = text(record.summary, `${field}.summary`, issues);
  const observations = (key: 'characteristics' | 'limitations') =>
    list(
      record[key],
      `${field}.${key}`,
      0,
      TRANSFER_ANALYSIS_LIMITS.maxListEntries,
      issues,
      observation,
    );
  const characteristics = observations('characteristics');
  const limitations = observations('limitations');

  if (status === 'assessed' && characteristics?.length === 0) {
    issues.push(
      `${field}.characteristics must not be empty when the team was assessed`,
    );
  }

  return status && summary !== null && characteristics && limitations
    ? { status, summary, characteristics, limitations }
    : null;
}

function observation(
  value: unknown,
  field: string,
  issues: string[],
): DraftObservation | null {
  const record = exactObject(
    value,
    field,
    ['statement', 'evidence'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const statement = text(record.statement, `${field}.statement`, issues);
  const evidence = referenceList(record.evidence, `${field}.evidence`, issues);

  return statement !== null && evidence ? { statement, evidence } : null;
}

function squadNeed(
  value: unknown,
  field: string,
  issues: string[],
): DraftSquadNeed | null {
  const record = exactObject(
    value,
    field,
    ['position', 'priority', 'rationale', 'evidence'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const position = oneOf(
    record.position,
    `${field}.position`,
    OBSERVED_POSITIONS,
    issues,
  );
  const priority = oneOf(
    record.priority,
    `${field}.priority`,
    PRIORITIES,
    issues,
  );
  const rationale = text(record.rationale, `${field}.rationale`, issues);
  const evidence = referenceList(record.evidence, `${field}.evidence`, issues);

  return position && priority && rationale !== null && evidence
    ? { position, priority, rationale, evidence }
    : null;
}

// --- Evidence references -----------------------------------------------------

const REFERENCE_FIELDS = {
  team_metric: ['kind', 'metric', 'measure'],
  formation: ['kind', 'formation'],
  position_usage: ['kind', 'position'],
  player_metric: ['kind', 'playerId', 'metric'],
} as const satisfies Record<EvidenceReference['kind'], readonly string[]>;

/** At least one: a claim without evidence is not accepted. */
function referenceList(
  value: unknown,
  field: string,
  issues: string[],
): EvidenceReference[] | null {
  return list(
    value,
    field,
    1,
    TRANSFER_ANALYSIS_LIMITS.maxEvidenceItems,
    issues,
    reference,
  );
}

function reference(
  value: unknown,
  field: string,
  issues: string[],
): EvidenceReference | null {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    issues.push(`${field} must be an object with a kind`);
    return null;
  }

  const kind = oneOf(value.kind, `${field}.kind`, EVIDENCE_KINDS, issues);

  switch (kind) {
    case null:
      return null;
    case 'team_metric': {
      const record = exactObject(value, field, REFERENCE_FIELDS[kind], issues);

      if (!record) {
        return null;
      }

      const { method, measure } = teamMetricReference(record, field, issues);

      return method && measure
        ? { kind, metric: record.metric as string, measure }
        : null;
    }
    case 'formation': {
      const record = exactObject(value, field, REFERENCE_FIELDS[kind], issues);
      const formation =
        record && text(record.formation, `${field}.formation`, issues);

      return formation === null ? null : { kind, formation };
    }
    case 'position_usage': {
      const record = exactObject(value, field, REFERENCE_FIELDS[kind], issues);
      const position =
        record &&
        oneOf(
          record.position,
          `${field}.position`,
          POSITIONS_OR_UNKNOWN,
          issues,
        );

      return position && { kind, position };
    }
    case 'player_metric': {
      const record = exactObject(value, field, REFERENCE_FIELDS[kind], issues);

      if (!record) {
        return null;
      }

      const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
      const metric = playerMetricId(record.metric, `${field}.metric`, issues);

      return playerId !== null && metric !== null
        ? { kind, playerId, metric }
        : null;
    }
  }
}

function playerMetricId(
  value: unknown,
  field: string,
  issues: string[],
): string | null {
  const definition =
    typeof value === 'string' ? findCandidateMetric(value) : undefined;

  if (!definition) {
    issues.push(
      `${field} must be a supported metric id (e.g. "goals.per90", "passAccuracy", "minutesPlayed")`,
    );
    return null;
  }

  return definition.id;
}

// --- Candidates --------------------------------------------------------------

const CANDIDATE_FIELDS = [
  'playerId',
  'role',
  'relevantMetrics',
  'explanation',
  'strengths',
  'risks',
  'uncertainties',
] as const satisfies readonly (keyof DraftCandidate)[];

function candidate(
  value: unknown,
  field: string,
  issues: string[],
): DraftCandidate | null {
  const record = exactObject(value, field, CANDIDATE_FIELDS, issues);

  if (!record) {
    return null;
  }

  const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
  const role = recruitmentRole(record.role, `${field}.role`, issues);
  const relevantMetrics = list(
    record.relevantMetrics,
    `${field}.relevantMetrics`,
    1,
    DRAFT_CANDIDATE_LIMITS.maxRelevantMetrics,
    issues,
    playerMetricId,
  );
  const explanation = text(record.explanation, `${field}.explanation`, issues);
  const strengths = textList(record.strengths, `${field}.strengths`, 1, issues);
  const risks = textList(record.risks, `${field}.risks`, 0, issues);
  const uncertainties = textList(
    record.uncertainties,
    `${field}.uncertainties`,
    0,
    issues,
  );

  if (relevantMetrics) {
    unique(relevantMetrics, `${field}.relevantMetrics`, 'metric', issues);
  }

  return playerId !== null &&
    role &&
    relevantMetrics &&
    explanation !== null &&
    strengths &&
    risks &&
    uncertainties
    ? {
        playerId,
        role,
        relevantMetrics,
        explanation,
        strengths,
        risks,
        uncertainties,
      }
    : null;
}
