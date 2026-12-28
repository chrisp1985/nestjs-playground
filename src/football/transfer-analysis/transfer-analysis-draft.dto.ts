import type {
  AnalysisEvidence,
  FormationEvidence,
  PlayerMetricEvidence,
  PositionUsageEvidence,
  SquadNeed,
  TacticalAssessment,
  TacticalObservation,
  TeamMetricEvidence,
} from './transfer-analysis.dto.js';

/*
 * The contract between the club analysis agent and the application: what
 * TRANSFER_ANALYSIS_SYSTEM_PROMPT asks the LLM to return. The LLM analyses
 * the recruiting club only; it names no candidates and has no tool to find
 * them.
 *
 * Who produces each field of TransferAnalysisResult:
 *
 *   tacticalAssessment
 *     status, summary              LLM
 *     characteristics, limitations LLM statements; evidence resolved (below)
 *     formations, matchesWithoutFormation
 *                                  application: tactical profile
 *   squadNeeds                     LLM; evidence resolved (below)
 *   recommendations[]
 *     role                         LLM: the squad need the player answers
 *     explanation, strengths, risks, uncertainties
 *                                  application, or a separate LLM phase that
 *                                  sees only the final list (narrative/)
 *     everything else              application (selection/, scoring/, ...)
 *   executiveSummary               as for the explanations
 *   missingEvidence                LLM; the application adds to it
 *   everything else                application
 *
 * Evidence is cited by reference, without values: the application looks up
 * the value and coverage in the data the tools returned, so a figure in an
 * `evidence` field can never be one the LLM made up. A reference that does
 * not resolve must be rejected, not repaired.
 *
 * The draft is untrusted input. transfer-analysis-draft.validation.ts checks
 * its structure only; transfer-analysis.evidence.ts verifies that its
 * references resolve to evidence the run retrieved.
 */

type ReferenceTo<
  Evidence extends AnalysisEvidence,
  Key extends keyof Evidence,
> = Pick<Evidence, 'kind' | Key>;

/** Names an AnalysisEvidence item; the application adds its values. */
export type EvidenceReference =
  | ReferenceTo<TeamMetricEvidence, 'metric' | 'measure'>
  | ReferenceTo<FormationEvidence, 'formation'>
  | ReferenceTo<PositionUsageEvidence, 'position'>
  | (ReferenceTo<PlayerMetricEvidence, 'playerId'> & {
      /** Candidate metric id, e.g. `progressivePasses.per90`. */
      metric: string;
    });

export interface DraftObservation extends Pick<
  TacticalObservation,
  'statement'
> {
  /** At least one. */
  evidence: EvidenceReference[];
}

export interface DraftTacticalAssessment extends Pick<
  TacticalAssessment,
  'status' | 'summary'
> {
  /** At least one when assessed. */
  characteristics: DraftObservation[];
  limitations: DraftObservation[];
}

/** A squad need, and the recruitment role that would answer it. */
export interface DraftSquadNeed extends Pick<
  SquadNeed,
  'position' | 'priority' | 'rationale'
> {
  /** What a recruited player would do. */
  roleDescription: string;
  /** At least one. */
  evidence: EvidenceReference[];
}

export interface TransferAnalysisDraft {
  tacticalAssessment: DraftTacticalAssessment;
  /** At most one per position: each is one recruitment role. */
  squadNeeds: DraftSquadNeed[];
  /** At least one when there is no squad need. */
  missingEvidence: string[];
}
