import { isDeepStrictEqual } from 'node:util';
import {
  boundedInteger,
  oneOf,
} from '../../recruitment/transfer-candidate.validation.js';
import {
  cited,
  failedLookup,
} from '../feasibility/transfer-feasibility.validation.js';
import {
  DATE_OF_BIRTH_FIELDS,
  playerDateOfBirth,
} from '../recruitment-evidence/recruitment-evidence.file.js';
import {
  boundedNumber,
  exactObject,
  isoDate,
  list,
  text,
  textList,
  TRANSFER_ANALYSIS_LIMITS,
  unique,
} from '../transfer-analysis.validation-primitives.js';
import { clubRecruitmentProfile } from './club-recruitment-profile.js';
import {
  AGE_GAPS,
  PREFERENCE_REASONS,
  type PlayerAgeAssessment,
  type PreferenceAdjustment,
  type RecruitmentPreferenceAssessment,
} from './recruitment-preference.dto.js';
import {
  AGE_PREFERENCE_RULES,
  ageFinding,
  citeDatesOfBirth,
  preferenceAdjustment,
} from './recruitment-preference.rules.js';

/*
 * Runtime validation of a recruitment preference: first its shape, then
 * whether the age follows from the quoted dates of birth and the adjustment
 * from the quoted profile. The profile stored in the result is used, so
 * results stay valid when the configured one changes.
 */

// --- Shape -------------------------------------------------------------------

/** Well beyond any age the evidence rules allow at a later assessment. */
const MAX_AGE = 150;

export function recruitmentPreference(
  value: unknown,
  field: string,
  issues: string[],
): RecruitmentPreferenceAssessment | null {
  const record = exactObject(
    value,
    field,
    ['assessedOn', 'profile', 'age', 'adjustment', 'limitations'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const assessedOn = isoDate(record.assessedOn, `${field}.assessedOn`, issues);
  const profile =
    record.profile === null
      ? null
      : clubRecruitmentProfile(record.profile, `${field}.profile`, issues);
  const age = ageAssessment(record.age, `${field}.age`, issues);
  const adjustment = adjustmentOf(
    record.adjustment,
    `${field}.adjustment`,
    issues,
  );
  const limitations = textList(
    record.limitations,
    `${field}.limitations`,
    1,
    issues,
  );

  return assessedOn !== null &&
    (record.profile === null || profile) &&
    age &&
    adjustment &&
    limitations
    ? { assessedOn, profile, age, adjustment, limitations }
    : null;
}

function ageAssessment(
  value: unknown,
  field: string,
  issues: string[],
): PlayerAgeAssessment | null {
  const record = exactObject(
    value,
    field,
    [
      'status',
      'reason',
      'years',
      'dateOfBirth',
      'statement',
      'evidence',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const before = issues.length;
  const status = oneOf(
    record.status,
    `${field}.status`,
    ['known', 'unknown'] as const,
    issues,
  );
  const reason =
    record.reason === null
      ? null
      : oneOf(record.reason, `${field}.reason`, AGE_GAPS, issues);
  const years =
    record.years === null
      ? null
      : boundedInteger(record.years, `${field}.years`, 0, MAX_AGE, issues);
  const dateOfBirth =
    record.dateOfBirth === null
      ? null
      : isoDate(record.dateOfBirth, `${field}.dateOfBirth`, issues);
  const statement = text(record.statement, `${field}.statement`, issues);
  const evidence = list(
    record.evidence,
    `${field}.evidence`,
    0,
    TRANSFER_ANALYSIS_LIMITS.maxEvidenceItems,
    issues,
    cited(DATE_OF_BIRTH_FIELDS, playerDateOfBirth),
  );

  return issues.length === before && status && statement !== null && evidence
    ? { status, reason, years, dateOfBirth, statement, evidence }
    : null;
}

function adjustmentOf(
  value: unknown,
  field: string,
  issues: string[],
): PreferenceAdjustment | null {
  const record = exactObject(
    value,
    field,
    [
      'reason',
      'yearsOutsideRange',
      'limitPoints',
      'points',
      'rankingScore',
      'statement',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const { maxPoints } = AGE_PREFERENCE_RULES;
  const reason = oneOf(
    record.reason,
    `${field}.reason`,
    PREFERENCE_REASONS,
    issues,
  );
  const yearsOutsideRange =
    record.yearsOutsideRange === null
      ? null
      : boundedInteger(
          record.yearsOutsideRange,
          `${field}.yearsOutsideRange`,
          0,
          MAX_AGE,
          issues,
        );
  const limitPoints = boundedNumber(
    record.limitPoints,
    `${field}.limitPoints`,
    0,
    maxPoints,
    issues,
  );
  const points = boundedNumber(
    record.points,
    `${field}.points`,
    -maxPoints,
    maxPoints,
    issues,
  );
  const rankingScore = boundedNumber(
    record.rankingScore,
    `${field}.rankingScore`,
    -maxPoints,
    100 + maxPoints,
    issues,
  );
  const statement = text(record.statement, `${field}.statement`, issues);

  return reason &&
    (record.yearsOutsideRange === null || yearsOutsideRange !== null) &&
    limitPoints !== null &&
    points !== null &&
    rankingScore !== null &&
    statement !== null
    ? {
        reason,
        yearsOutsideRange,
        limitPoints,
        points,
        rankingScore,
        statement,
      }
    : null;
}

// --- Consistency -------------------------------------------------------------

export interface PreferenceSubject {
  clubId: string;
  playerId: string;
  suitabilityScore: number;
  /** Of the feasibility assessment, which rests on the same evidence. */
  assessedOn: string | undefined;
}

export function checkRecruitmentPreference(
  { assessedOn, profile, age, adjustment }: RecruitmentPreferenceAssessment,
  subject: PreferenceSubject,
  field: string,
  issues: string[],
): void {
  const expect = (actual: unknown, expected: unknown, path: string) => {
    if (!isDeepStrictEqual(actual, expected)) {
      issues.push(
        `${field}.${path} must be ${JSON.stringify(expected)}, as the profile and evidence show`,
      );
    }
  };

  if (subject.assessedOn !== undefined) {
    expect(assessedOn, subject.assessedOn, 'assessedOn');
  }

  if (profile && profile.clubId !== subject.clubId) {
    issues.push(`${field}.profile must be of the requested club`);
  }

  if (age.evidence.some((item) => item.playerId !== subject.playerId)) {
    issues.push(`${field}.age quotes evidence about another player`);
  }

  unique(
    age.evidence.map((item) => item.recordId),
    `${field}.age.evidence`,
    'recordId',
    issues,
  );
  expect(
    age.evidence.map((item) => item.use),
    citeDatesOfBirth(age.evidence, assessedOn).map((item) => item.use),
    'age.evidence uses',
  );

  const { statement: _age, evidence, ...finding } = age;
  const expected = ageFinding(evidence, assessedOn, failedLookup(age));

  expect(finding, expected, 'age finding');

  const { statement: _adjustment, ...applied } = adjustment;

  expect(
    applied,
    preferenceAdjustment(profile, expected.years, subject.suitabilityScore),
    'adjustment',
  );
}
