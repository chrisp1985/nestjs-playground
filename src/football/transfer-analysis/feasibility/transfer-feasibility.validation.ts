import { isDeepStrictEqual } from 'node:util';
import type { RecommendationCompetitiveContext } from '../competitive-context/competitive-context.dto.js';
import {
  oneOf,
  requiredId,
} from '../../recruitment/transfer-candidate.validation.js';
import {
  AVAILABILITY_REPORT_FIELDS,
  availabilityReport,
  COMPLETED_TRANSFER_FIELDS,
  completedTransfer,
  FEE_ESTIMATE_FIELDS,
  feeEstimate,
  RECRUITMENT_EVIDENCE_LIMITS,
  reputationMethodology,
  RIVALRY_FIELDS,
  rivalry,
  scoredReputation,
} from '../recruitment-evidence/recruitment-evidence.file.js';
import type {
  ClubReputationAssessment,
  EvidenceProvenance,
  WithheldTransfer,
} from '../recruitment-evidence/recruitment-evidence.types.js';
import type {
  RecommendationObservedClub,
  RecruitmentPolicy,
} from '../transfer-analysis.dto.js';
import {
  boundedNumber,
  exactObject,
  isoDate,
  list,
  text,
  textList,
  TRANSFER_ANALYSIS_LIMITS,
  unique,
  withPresent,
} from '../transfer-analysis.validation-primitives.js';
import {
  AVAILABILITY_STATUSES,
  EVIDENCE_USES,
  FEASIBILITY_GAPS,
  FEE_COMPARISON_STATUSES,
  POLICY_FLAG_CODES,
  POLICY_FLAG_STRENGTHS,
  POLICY_STATUSES,
  RECENT_TRANSFER_STATUSES,
  REPUTATION_STATUSES,
  RIVALRY_STATUSES,
  SPORTING_SIGNAL_STATUSES,
  type Cited,
  type FeasibilitySignal,
  type FeasibilitySignals,
  type FeeAssessment,
  type PolicyAssessment,
  type PolicyFlag,
  type SportingSignal,
  type TransferFeasibilityAssessment,
} from './transfer-feasibility.dto.js';
import {
  availabilityFinding,
  citeBySource,
  citeReputations,
  citeRivalries,
  feeFinding,
  MAX_CITED_RECORDS,
  policyFlags,
  policyStatus,
  reputationFinding,
  rivalryFinding,
  sportingStatus,
  type Finding,
  unidentifiedTransferGap,
  type OverridingGap,
} from './transfer-feasibility.rules.js';
import {
  CURRENT_TRANSFER_RULES,
  LEGACY_TRANSFER_RULES,
} from './transfer-rules.versions.js';
import {
  THRESHOLD_FIELDS,
  thresholdIssues,
  type TransferFeasibilityThresholds,
} from './transfer-feasibility.thresholds.js';

/*
 * Runtime validation of a feasibility assessment: first its shape, then
 * whether every finding follows from the policy and the evidence it quotes.
 * The second part applies the same rules as TransferFeasibilityService, with
 * the date and thresholds stored in the assessment, so stored results stay
 * valid when the configured thresholds change.
 */

export type Reader<T> = (
  value: unknown,
  field: string,
  issues: string[],
) => T | null;

// --- Shape -------------------------------------------------------------------

export function transferFeasibility(
  value: unknown,
  field: string,
  issues: string[],
): TransferFeasibilityAssessment | null {
  const record = exactObject(
    value,
    field,
    [
      'basis',
      'assessedOn',
      'thresholds',
      'policy',
      'fee',
      'signals',
      'limitations',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const basis = oneOf(
    record.basis,
    `${field}.basis`,
    ['application_rules'] as const,
    issues,
  );
  const assessedOn = isoDate(record.assessedOn, `${field}.assessedOn`, issues);
  const thresholds = thresholdValues(
    record.thresholds,
    `${field}.thresholds`,
    issues,
  );
  const policy = policyAssessment(record.policy, `${field}.policy`, issues);
  const fee = feeAssessment(record.fee, `${field}.fee`, issues);
  const signals = feasibilitySignals(
    record.signals,
    `${field}.signals`,
    issues,
  );
  const limitations = textList(
    record.limitations,
    `${field}.limitations`,
    1,
    issues,
  );

  return basis &&
    assessedOn !== null &&
    thresholds &&
    policy &&
    fee &&
    signals &&
    limitations
    ? { basis, assessedOn, thresholds, policy, fee, signals, limitations }
    : null;
}

function thresholdValues(
  value: unknown,
  field: string,
  issues: string[],
): TransferFeasibilityThresholds | null {
  const record = exactObject(value, field, THRESHOLD_FIELDS, issues);

  if (!record) {
    return null;
  }

  const problems = thresholdIssues(record);

  issues.push(...problems.map((problem) => `${field}.${problem}`));

  return problems.length === 0
    ? ({ ...record } as unknown as TransferFeasibilityThresholds)
    : null;
}

function policyAssessment(
  value: unknown,
  field: string,
  issues: string[],
): PolicyAssessment | null {
  const record = exactObject(
    value,
    field,
    ['status', 'appliedToSelection', 'flags'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const status = oneOf(
    record.status,
    `${field}.status`,
    POLICY_STATUSES,
    issues,
  );
  const flags = list(
    record.flags,
    `${field}.flags`,
    0,
    POLICY_FLAG_CODES.length,
    issues,
    policyFlag,
  );

  const { appliedToSelection } = record;

  if (typeof appliedToSelection !== 'boolean') {
    issues.push(`${field}.appliedToSelection must be a boolean`);
    return null;
  }

  return status && flags ? { status, appliedToSelection, flags } : null;
}

const policyFlag: Reader<PolicyFlag> = (value, field, issues) => {
  const record = exactObject(
    value,
    field,
    ['code', 'strength', 'clubIds', 'statement'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const code = oneOf(record.code, `${field}.code`, POLICY_FLAG_CODES, issues);
  const strength = oneOf(
    record.strength,
    `${field}.strength`,
    POLICY_FLAG_STRENGTHS,
    issues,
  );
  const clubIds = list(
    record.clubIds,
    `${field}.clubIds`,
    0,
    // Every observed club, and the destinations of later transfers.
    2 * TRANSFER_ANALYSIS_LIMITS.maxObservedClubs,
    issues,
    requiredId,
  );
  const statement = text(record.statement, `${field}.statement`, issues);

  return code && strength && clubIds && statement !== null
    ? { code, strength, clubIds, statement }
    : null;
};

const SIGNAL_FIELDS = ['status', 'reason', 'statement', 'evidence'] as const;

function feeAssessment(
  value: unknown,
  field: string,
  issues: string[],
): FeeAssessment | null {
  const record = exactObject(
    value,
    field,
    [
      ...SIGNAL_FIELDS,
      'maxFeePerPlayerGbp',
      'estimatedRangeGbp',
      'conflictingEstimates',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const finding = signalParts(
    record,
    field,
    FEE_COMPARISON_STATUSES,
    cited(FEE_ESTIMATE_FIELDS, feeEstimate),
    issues,
  );
  const amount = (item: unknown, itemField: string) =>
    boundedNumber(
      item,
      itemField,
      0,
      RECRUITMENT_EVIDENCE_LIMITS.maxFeeGbp,
      issues,
    );
  const maxFeePerPlayerGbp =
    record.maxFeePerPlayerGbp === null
      ? null
      : amount(record.maxFeePerPlayerGbp, `${field}.maxFeePerPlayerGbp`);
  const range =
    record.estimatedRangeGbp === null
      ? null
      : exactObject(
          record.estimatedRangeGbp,
          `${field}.estimatedRangeGbp`,
          ['minGbp', 'maxGbp'] as const,
          issues,
        );
  const minGbp =
    range && amount(range.minGbp, `${field}.estimatedRangeGbp.minGbp`);
  const maxGbp =
    range && amount(range.maxGbp, `${field}.estimatedRangeGbp.maxGbp`);
  const { conflictingEstimates } = record;

  if (typeof conflictingEstimates !== 'boolean') {
    issues.push(`${field}.conflictingEstimates must be a boolean`);
    return null;
  }

  if (
    !finding ||
    (record.maxFeePerPlayerGbp !== null && maxFeePerPlayerGbp === null) ||
    (record.estimatedRangeGbp !== null && (minGbp === null || maxGbp === null))
  ) {
    return null;
  }

  return {
    ...finding,
    maxFeePerPlayerGbp,
    estimatedRangeGbp:
      minGbp !== null && maxGbp !== null ? { minGbp, maxGbp } : null,
    conflictingEstimates,
  };
}

function feasibilitySignals(
  value: unknown,
  field: string,
  issues: string[],
): FeasibilitySignals | null {
  const record = exactObject(
    value,
    field,
    [
      'rivalry',
      'recentTransfer',
      'availability',
      'reputation',
      'sporting',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const read = <Status extends string, Evidence>(
    key: 'rivalry' | 'recentTransfer' | 'availability' | 'reputation',
    statuses: readonly Status[],
    item: Reader<Cited<Evidence>>,
    optional: readonly string[] = [],
  ) => {
    const signal = exactObject(
      record[key],
      `${field}.${key}`,
      withPresent(record[key], SIGNAL_FIELDS, optional),
      issues,
    );

    return (
      signal && signalParts(signal, `${field}.${key}`, statuses, item, issues)
    );
  };
  const rivalrySignal = read(
    'rivalry',
    RIVALRY_STATUSES,
    cited(RIVALRY_FIELDS, rivalry),
  );
  const transferSignal = read(
    'recentTransfer',
    RECENT_TRANSFER_STATUSES,
    cited(COMPLETED_TRANSFER_FIELDS, completedTransfer),
    // Absent before ranking policy 1.2.0; checkFeasibility knows the version.
    ['withheldTransfers'],
  );
  const recentTransfer =
    transferSignal &&
    withWithheld(
      transferSignal,
      record.recentTransfer as Record<string, unknown>,
      `${field}.recentTransfer`,
      issues,
    );
  const availability = read(
    'availability',
    AVAILABILITY_STATUSES,
    cited(AVAILABILITY_REPORT_FIELDS, availabilityReport),
  );
  const reputation = read(
    'reputation',
    REPUTATION_STATUSES,
    cited(REPUTATION_FIELDS, reputationScore),
  );
  const sporting = sportingSignal(record.sporting, `${field}.sporting`, issues);

  return rivalrySignal &&
    recentTransfer &&
    availability &&
    reputation &&
    sporting
    ? {
        rivalry: rivalrySignal,
        recentTransfer,
        availability,
        reputation,
        sporting,
      }
    : null;
}

/** The signal with the withheld transfers of the stored one, if it has any. */
function withWithheld(
  signal: FeasibilitySignals['recentTransfer'],
  { withheldTransfers: value }: Record<string, unknown>,
  field: string,
  issues: string[],
): FeasibilitySignals['recentTransfer'] | null {
  if (value === undefined) {
    return signal;
  }

  const withheldTransfers = list(
    value,
    `${field}.withheldTransfers`,
    0,
    MAX_CITED_RECORDS,
    issues,
    withheldTransfer,
  );

  return withheldTransfers && { ...signal, withheldTransfers };
}

const withheldTransfer: Reader<WithheldTransfer> = (value, field, issues) => {
  const record = exactObject(
    value,
    field,
    [
      'recordId',
      'source',
      'playerId',
      'fromClubId',
      'toClubId',
      'completedDate',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const count = issues.length;
  const orNull = (
    key: 'fromClubId' | 'toClubId' | 'completedDate',
    read: Reader<string>,
  ) =>
    record[key] === null ? null : read(record[key], `${field}.${key}`, issues);
  const recordId = text(record.recordId, `${field}.recordId`, issues);
  const source = text(record.source, `${field}.source`, issues);
  const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
  const fromClubId = orNull('fromClubId', requiredId);
  const toClubId = orNull('toClubId', requiredId);
  const completedDate = orNull('completedDate', isoDate);

  return issues.length === count &&
    recordId !== null &&
    source !== null &&
    playerId !== null
    ? { recordId, source, playerId, fromClubId, toClubId, completedDate }
    : null;
};

function signalParts<Status extends string, Evidence>(
  record: Record<(typeof SIGNAL_FIELDS)[number], unknown>,
  field: string,
  statuses: readonly Status[],
  item: Reader<Cited<Evidence>>,
  issues: string[],
): FeasibilitySignal<Status, Evidence> | null {
  const status = oneOf(record.status, `${field}.status`, statuses, issues);
  const reason =
    record.reason === null
      ? null
      : oneOf(record.reason, `${field}.reason`, FEASIBILITY_GAPS, issues);
  const statement = text(record.statement, `${field}.statement`, issues);
  const evidence = list(
    record.evidence,
    `${field}.evidence`,
    0,
    TRANSFER_ANALYSIS_LIMITS.maxEvidenceItems,
    issues,
    item,
  );

  return status &&
    (record.reason === null || reason !== null) &&
    statement !== null &&
    evidence
    ? { status, reason, statement, evidence }
    : null;
}

function sportingSignal(
  value: unknown,
  field: string,
  issues: string[],
): SportingSignal | null {
  const record = exactObject(
    value,
    field,
    ['status', 'statement'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const status = oneOf(
    record.status,
    `${field}.status`,
    SPORTING_SIGNAL_STATUSES,
    issues,
  );
  const statement = text(record.statement, `${field}.statement`, issues);

  return status && statement !== null ? { status, statement } : null;
}

const REPUTATION_FIELDS = [
  'recordId',
  'source',
  'reference',
  'asOfDate',
  'clubId',
  'score',
  'methodology',
] as const;

const reputationScore: Reader<ClubReputationAssessment> = (
  value,
  field,
  issues,
) => {
  const record = exactObject(value, field, REPUTATION_FIELDS, issues);
  const methodology =
    record &&
    reputationMethodology(record.methodology, `${field}.methodology`, issues);

  return record && methodology
    ? scoredReputation(record, methodology, field, issues)
    : null;
};

/** A record as read by `read`, which has these fields, with its use. */
export function cited<K extends string, T extends EvidenceProvenance>(
  fields: readonly K[],
  read: Reader<T>,
): Reader<Cited<T>> {
  return (value, field, issues) => {
    const record = exactObject(value, field, [...fields, 'use'], issues);

    if (!record) {
      return null;
    }

    const { use: givenUse, ...rest } = record as Record<string, unknown>;
    const use = oneOf(givenUse, `${field}.use`, EVIDENCE_USES, issues);
    const item = read(rest, field, issues);

    return use && item ? { ...item, use } : null;
  };
}

// --- Consistency -------------------------------------------------------------

export interface FeasibilitySubject {
  policy: RecruitmentPolicy | undefined;
  targetClubId: string;
  playerId: string;
  observedClub: RecommendationObservedClub;
  competitiveContext: RecommendationCompetitiveContext | undefined;
  /** Whether the recommendation was ranked by the ranking policy. */
  ranked: boolean;
  /** Whether it was made before ranking policy 1.2.0; see the rules. */
  legacyTransferRules: boolean;
}

/** Every finding must be the one the rules give for the quoted evidence. */
export function checkFeasibility(
  assessment: TransferFeasibilityAssessment,
  subject: FeasibilitySubject,
  field: string,
  issues: string[],
): void {
  const { assessedOn, thresholds, policy, fee, signals } = assessment;
  const { rivalry, recentTransfer, availability, reputation } = signals;
  const { targetClubId, observedClub } = subject;
  const transferRules = subject.legacyTransferRules
    ? LEGACY_TRANSFER_RULES
    : CURRENT_TRANSFER_RULES;
  const expect = (actual: unknown, expected: unknown, path: string) => {
    if (!isDeepStrictEqual(actual, expected)) {
      issues.push(
        `${field}.${path} must be ${JSON.stringify(expected)}, as the policy and evidence show`,
      );
    }
  };
  const expectFinding = (
    { status, reason }: Finding<string>,
    expected: Finding<string>,
    path: string,
  ) => {
    expect(status, expected.status, `${path}.status`);
    expect(reason, expected.reason, `${path}.reason`);
  };
  const expectUses = <T extends EvidenceProvenance>(
    actual: readonly Cited<T>[],
    expected: readonly Cited<T>[],
    path: string,
  ) => {
    expect(
      actual.map((item) => item.use),
      expected.map((item) => item.use),
      `${path}.evidence uses`,
    );
    unique(
      actual.map((item) => item.recordId),
      `${field}.${path}.evidence`,
      'recordId',
      issues,
    );
  };

  checkSubjects(assessment, subject, field, issues);

  expect(
    policy.appliedToSelection,
    subject.ranked && subject.policy !== undefined,
    'policy.appliedToSelection',
  );

  // Fee
  expectUses(
    fee.evidence,
    citeBySource(fee.evidence, assessedOn, thresholds.feeEstimateMaxAgeDays),
    'fee',
  );
  const cap = subject.policy?.maxFeePerPlayerGbp ?? null;
  const feeExpected = feeFinding(cap, fee.evidence, failedLookup(fee));

  expect(fee.maxFeePerPlayerGbp, cap, 'fee.maxFeePerPlayerGbp');
  expectFinding(fee, feeExpected, 'fee');
  expect(
    fee.estimatedRangeGbp,
    feeExpected.estimatedRangeGbp,
    'fee.estimatedRangeGbp',
  );
  expect(
    fee.conflictingEstimates,
    feeExpected.conflictingEstimates,
    'fee.conflictingEstimates',
  );

  // Signals
  const clubGap = (signal: { reason: unknown; evidence: unknown[] }) =>
    observedClub.club === null ? 'ambiguous_club' : failedLookup(signal);

  expectUses(
    rivalry.evidence,
    citeRivalries(rivalry.evidence, assessedOn),
    'signals.rivalry',
  );
  expectFinding(
    rivalry,
    rivalryFinding(rivalry.evidence, clubGap(rivalry)),
    'signals.rivalry',
  );
  // Taken at their word: they are held, but no evidence is quoted for them.
  if (
    subject.legacyTransferRules ===
    (recentTransfer.withheldTransfers !== undefined)
  ) {
    issues.push(
      `${field}.signals.recentTransfer must ${subject.legacyTransferRules ? 'not ' : ''}have withheldTransfers under its ranking policy`,
    );
  }

  expectUses(
    recentTransfer.evidence,
    transferRules.cite(recentTransfer.evidence, assessedOn),
    'signals.recentTransfer',
  );
  expectFinding(
    recentTransfer,
    transferRules.finding(
      recentTransfer.evidence,
      assessedOn,
      thresholds.recentTransferWindowDays,
      failedLookup(recentTransfer) ??
        (subject.legacyTransferRules
          ? null
          : unidentifiedTransferGap(
              recentTransfer.evidence,
              recentTransfer.withheldTransfers ?? [],
            )),
    ),
    'signals.recentTransfer',
  );
  expectUses(
    availability.evidence,
    citeBySource(
      availability.evidence,
      assessedOn,
      thresholds.availabilityMaxAgeDays,
    ),
    'signals.availability',
  );
  expectFinding(
    availability,
    availabilityFinding(availability.evidence, failedLookup(availability)),
    'signals.availability',
  );
  expectUses(
    reputation.evidence,
    citeReputations(
      reputation.evidence,
      assessedOn,
      thresholds.reputationMaxAgeDays,
    ),
    'signals.reputation',
  );
  expectFinding(
    reputation,
    reputationFinding(targetClubId, reputation.evidence, clubGap(reputation)),
    'signals.reputation',
  );
  expect(
    signals.sporting.status,
    sportingStatus(
      subject.competitiveContext,
      thresholds.materialPointsPerGameDifference,
    ),
    'signals.sporting.status',
  );

  // Policy
  const flags = policyFlags(
    subject.policy,
    observedClub,
    transferRules.laterClubIds(observedClub, recentTransfer.evidence),
    feeExpected.status,
  );

  expect(
    policy.flags.map(({ statement: _statement, ...flag }) => flag),
    flags,
    'policy.flags',
  );
  expect(policy.status, policyStatus(subject.policy, flags), 'policy.status');
}

/** A failed lookup is taken at its word, as long as it quotes nothing. */
export function failedLookup({
  reason,
  evidence,
}: {
  reason: unknown;
  evidence: readonly unknown[];
}): Extract<OverridingGap, 'lookup_failed'> | null {
  return reason === 'lookup_failed' && evidence.length === 0
    ? 'lookup_failed'
    : null;
}

/** The evidence must be about this player and these two clubs. */
function checkSubjects(
  { fee, signals }: TransferFeasibilityAssessment,
  { playerId, targetClubId, observedClub }: FeasibilitySubject,
  field: string,
  issues: string[],
): void {
  const ofPlayer = [
    ...fee.evidence,
    ...signals.recentTransfer.evidence,
    ...(signals.recentTransfer.withheldTransfers ?? []),
    ...signals.availability.evidence,
  ].every((item) => item.playerId === playerId);
  const clubIds = [targetClubId, observedClub.club?.clubId];
  const ofClubs = [
    ...signals.rivalry.evidence.flatMap((item) => item.clubIds),
    ...signals.reputation.evidence.map((item) => item.clubId),
  ].every((clubId) => observedClub.club !== null && clubIds.includes(clubId));

  if (!ofPlayer) {
    issues.push(`${field} quotes evidence about another player`);
  }

  if (!ofClubs) {
    issues.push(
      `${field} quotes evidence about clubs other than the requested and the most recent observed one`,
    );
  }
}
