import {
  boundedInteger,
  oneOf,
  requiredId,
} from '../../recruitment/transfer-candidate.validation.js';
import {
  boundedNumber,
  exactObject,
  isoDate,
  list,
  text,
  unique,
  withPresent,
} from '../transfer-analysis.validation-primitives.js';
import { ageOn } from './player-age.js';
import {
  COMPLETED_TRANSFER_TYPES,
  REPORTED_AVAILABILITIES,
  type AvailabilityReport,
  type ClubReputationAssessment,
  type ClubRivalry,
  type CompletedTransfer,
  type EvidenceProvenance,
  type PlayerDateOfBirth,
  type RecruitmentEvidenceRecords,
  type ReputationMethodology,
  type TransferFeeEstimate,
} from './recruitment-evidence.types.js';

/*
 * The JSON format of locally recorded recruitment evidence. Records mirror
 * recruitment-evidence.types.ts, except that reputation methodologies are
 * declared once and referred to by id and version:
 *
 *   {
 *     "formatVersion": 1,
 *     "feeEstimates": [], "rivalries": [],
 *     "reputationMethodologies": [], "reputationAssessments": [],
 *     "completedTransfers": [], "availabilityReports": [],
 *     "datesOfBirth": []
 *   }
 *
 * datesOfBirth may be left out, as it is in files made before it existed.
 *
 * Validated strictly and as a whole: a wrong record is an error, never
 * skipped, so that evidence cannot go missing unnoticed.
 */

export const RECRUITMENT_EVIDENCE_LIMITS = {
  maxRecords: 100_000,
  maxFeeGbp: 1_000_000_000,
  maxReputationScale: 1_000_000,
  /** Names of sources and methodologies, which statements list. */
  maxNameLength: 150,
  /**
   * Age a date of birth may give on the date the source stated it. Far wider
   * than any professional's, to catch a mistyped year and nothing else.
   */
  minAge: 10,
  maxAge: 60,
} as const;

const MAX_REPORTED_ISSUES = 10;

export class InvalidRecruitmentEvidenceError extends Error {
  constructor(readonly issues: readonly string[]) {
    const more = issues.length - MAX_REPORTED_ISSUES;

    super(
      `Invalid recruitment evidence: ${issues.slice(0, MAX_REPORTED_ISSUES).join('; ')}${more > 0 ? ` (and ${more} more)` : ''}`,
    );
    this.name = 'InvalidRecruitmentEvidenceError';
  }
}

const FILE_FIELDS = [
  'formatVersion',
  'feeEstimates',
  'rivalries',
  'reputationMethodologies',
  'reputationAssessments',
  'completedTransfers',
  'availabilityReports',
] as const;

const OPTIONAL_FILE_FIELDS = ['datesOfBirth'] as const;

export function parseRecruitmentEvidenceFile(
  input: unknown,
): RecruitmentEvidenceRecords {
  const issues: string[] = [];
  const file = exactObject(
    input,
    'file',
    withPresent(input, FILE_FIELDS, OPTIONAL_FILE_FIELDS),
    issues,
  );

  if (!file) {
    throw new InvalidRecruitmentEvidenceError(issues);
  }

  if (file.formatVersion !== 1) {
    issues.push('formatVersion must be 1');
  }

  const records = <T>(
    field: (typeof FILE_FIELDS)[number] | (typeof OPTIONAL_FILE_FIELDS)[number],
    read: (value: unknown, field: string, issues: string[]) => T | null,
  ) =>
    list(
      file[field],
      field,
      0,
      RECRUITMENT_EVIDENCE_LIMITS.maxRecords,
      issues,
      read,
    ) ?? [];

  const methodologies = records(
    'reputationMethodologies',
    reputationMethodology,
  );
  const methodologyKeys = methodologies.map(methodologyKey);

  unique(
    methodologyKeys,
    'reputationMethodologies',
    'methodologyId and version',
    issues,
  );

  const evidence: RecruitmentEvidenceRecords = {
    feeEstimates: records('feeEstimates', feeEstimate),
    rivalries: records('rivalries', rivalry),
    reputationAssessments: records(
      'reputationAssessments',
      (value, field, found) =>
        reputationAssessment(
          value,
          field,
          new Map(
            methodologies.map((item, index) => [methodologyKeys[index], item]),
          ),
          found,
        ),
    ),
    completedTransfers: records('completedTransfers', completedTransfer),
    // A file names its clubs by the application's ids, so none is unknown.
    withheldTransfers: [],
    availabilityReports: records('availabilityReports', availabilityReport),
    datesOfBirth: Object.hasOwn(file, 'datesOfBirth')
      ? records('datesOfBirth', playerDateOfBirth)
      : [],
  };

  const recordIds = new Set<string>();

  for (const { recordId } of Object.values(evidence).flat()) {
    if (recordIds.has(recordId)) {
      issues.push(`recordId "${recordId}" is used more than once`);
    }

    recordIds.add(recordId);
  }

  if (issues.length > 0) {
    throw new InvalidRecruitmentEvidenceError(issues);
  }

  return evidence;
}

export function methodologyKey({
  methodologyId,
  version,
}: Pick<ReputationMethodology, 'methodologyId' | 'version'>): string {
  return JSON.stringify([methodologyId, version]);
}

// --- Records -----------------------------------------------------------------
// The field lists and readers without a methodology lookup are also used to
// validate the evidence quoted in a stored result.

const PROVENANCE_FIELDS = [
  'recordId',
  'source',
  'reference',
  'asOfDate',
] as const;

export const FEE_ESTIMATE_FIELDS = [
  ...PROVENANCE_FIELDS,
  'playerId',
  'basis',
  'minGbp',
  'maxGbp',
] as const;

export const RIVALRY_FIELDS = [...PROVENANCE_FIELDS, 'clubIds'] as const;

export const COMPLETED_TRANSFER_FIELDS = [
  ...PROVENANCE_FIELDS,
  'playerId',
  'fromClubId',
  'toClubId',
  'completedDate',
  'type',
] as const;

export const AVAILABILITY_REPORT_FIELDS = [
  ...PROVENANCE_FIELDS,
  'playerId',
  'availability',
  'summary',
] as const;

export const DATE_OF_BIRTH_FIELDS = [
  ...PROVENANCE_FIELDS,
  'playerId',
  'dateOfBirth',
] as const;

export const METHODOLOGY_FIELDS = [
  'methodologyId',
  'version',
  'name',
  'description',
  'scaleMin',
  'scaleMax',
  'materialDifference',
] as const;

type Fields<K extends string> = Record<K, unknown>;

function shortName(
  value: unknown,
  field: string,
  issues: string[],
): string | null {
  const name = text(value, field, issues);
  const { maxNameLength } = RECRUITMENT_EVIDENCE_LIMITS;

  if (name !== null && name.length > maxNameLength) {
    issues.push(`${field} must have at most ${maxNameLength} characters`);
    return null;
  }

  return name;
}

function provenance(
  record: Fields<(typeof PROVENANCE_FIELDS)[number]>,
  field: string,
  issues: string[],
): EvidenceProvenance | null {
  const recordId = requiredId(record.recordId, `${field}.recordId`, issues);
  const source = shortName(record.source, `${field}.source`, issues);
  const reference = text(record.reference, `${field}.reference`, issues);
  const asOfDate = isoDate(record.asOfDate, `${field}.asOfDate`, issues);

  return recordId !== null &&
    source !== null &&
    reference !== null &&
    asOfDate !== null
    ? { recordId, source, reference, asOfDate }
    : null;
}

export function feeEstimate(
  value: unknown,
  field: string,
  issues: string[],
): TransferFeeEstimate | null {
  const record = exactObject(value, field, FEE_ESTIMATE_FIELDS, issues);

  if (!record) {
    return null;
  }

  const origin = provenance(record, field, issues);
  const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
  const basis = oneOf(
    record.basis,
    `${field}.basis`,
    ['estimated_transfer_fee'] as const,
    issues,
  );
  const [minGbp, maxGbp] = (['minGbp', 'maxGbp'] as const).map((key) =>
    boundedInteger(
      record[key],
      `${field}.${key}`,
      0,
      RECRUITMENT_EVIDENCE_LIMITS.maxFeeGbp,
      issues,
    ),
  );

  if (minGbp !== null && maxGbp !== null && minGbp > maxGbp) {
    issues.push(`${field}.minGbp must not exceed maxGbp`);
    return null;
  }

  return origin &&
    playerId !== null &&
    basis &&
    minGbp !== null &&
    maxGbp !== null
    ? { ...origin, playerId, basis, minGbp, maxGbp }
    : null;
}

export function rivalry(
  value: unknown,
  field: string,
  issues: string[],
): ClubRivalry | null {
  const record = exactObject(value, field, RIVALRY_FIELDS, issues);

  if (!record) {
    return null;
  }

  const origin = provenance(record, field, issues);
  const clubIds = list(
    record.clubIds,
    `${field}.clubIds`,
    2,
    2,
    issues,
    requiredId,
  );

  if (clubIds && clubIds[0] === clubIds[1]) {
    issues.push(`${field}.clubIds must be two different clubs`);
    return null;
  }

  return origin && clubIds
    ? { ...origin, clubIds: clubIds as [string, string] }
    : null;
}

export function reputationMethodology(
  value: unknown,
  field: string,
  issues: string[],
): ReputationMethodology | null {
  const record = exactObject(value, field, METHODOLOGY_FIELDS, issues);

  if (!record) {
    return null;
  }

  const methodologyId = requiredId(
    record.methodologyId,
    `${field}.methodologyId`,
    issues,
  );
  const version = requiredId(record.version, `${field}.version`, issues);
  const name = shortName(record.name, `${field}.name`, issues);
  const description = text(record.description, `${field}.description`, issues);
  const max = RECRUITMENT_EVIDENCE_LIMITS.maxReputationScale;
  const [scaleMin, scaleMax, materialDifference] = (
    ['scaleMin', 'scaleMax', 'materialDifference'] as const
  ).map((key) =>
    boundedNumber(record[key], `${field}.${key}`, -max, max, issues),
  );

  if (
    methodologyId === null ||
    version === null ||
    name === null ||
    description === null ||
    scaleMin === null ||
    scaleMax === null ||
    materialDifference === null
  ) {
    return null;
  }

  if (
    scaleMin >= scaleMax ||
    materialDifference <= 0 ||
    materialDifference > scaleMax - scaleMin
  ) {
    issues.push(
      `${field}: scaleMin must be below scaleMax, and materialDifference positive and within the scale`,
    );
    return null;
  }

  return {
    methodologyId,
    version,
    name,
    description,
    scaleMin,
    scaleMax,
    materialDifference,
  };
}

function reputationAssessment(
  value: unknown,
  field: string,
  methodologies: ReadonlyMap<string, ReputationMethodology>,
  issues: string[],
): ClubReputationAssessment | null {
  const record = exactObject(
    value,
    field,
    [
      ...PROVENANCE_FIELDS,
      'clubId',
      'score',
      'methodologyId',
      'methodologyVersion',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const methodology = methodologies.get(
    JSON.stringify([record.methodologyId, record.methodologyVersion]),
  );

  if (!methodology) {
    issues.push(
      `${field} must refer to a declared reputation methodology by methodologyId and methodologyVersion`,
    );
    return null;
  }

  return scoredReputation(record, methodology, field, issues);
}

export function scoredReputation(
  record: Fields<(typeof PROVENANCE_FIELDS)[number] | 'clubId' | 'score'>,
  methodology: ReputationMethodology,
  field: string,
  issues: string[],
): ClubReputationAssessment | null {
  const origin = provenance(record, field, issues);
  const clubId = requiredId(record.clubId, `${field}.clubId`, issues);
  const score = boundedNumber(
    record.score,
    `${field}.score`,
    methodology.scaleMin,
    methodology.scaleMax,
    issues,
  );

  return origin && clubId !== null && score !== null
    ? { ...origin, clubId, score, methodology: { ...methodology } }
    : null;
}

export function completedTransfer(
  value: unknown,
  field: string,
  issues: string[],
): CompletedTransfer | null {
  const record = exactObject(value, field, COMPLETED_TRANSFER_FIELDS, issues);

  if (!record) {
    return null;
  }

  const origin = provenance(record, field, issues);
  const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
  const fromClubId =
    record.fromClubId === null
      ? null
      : requiredId(record.fromClubId, `${field}.fromClubId`, issues);
  const toClubId = requiredId(record.toClubId, `${field}.toClubId`, issues);
  const completedDate = isoDate(
    record.completedDate,
    `${field}.completedDate`,
    issues,
  );
  const type = oneOf(
    record.type,
    `${field}.type`,
    COMPLETED_TRANSFER_TYPES,
    issues,
  );

  if (
    !origin ||
    playerId === null ||
    (record.fromClubId !== null && fromClubId === null) ||
    toClubId === null ||
    completedDate === null ||
    !type
  ) {
    return null;
  }

  if (fromClubId === toClubId) {
    issues.push(`${field}: fromClubId and toClubId must differ`);
    return null;
  }

  if (completedDate > origin.asOfDate) {
    issues.push(
      `${field}.completedDate must not be after asOfDate: only completed transfers are recorded`,
    );
    return null;
  }

  return { ...origin, playerId, fromClubId, toClubId, completedDate, type };
}

export function availabilityReport(
  value: unknown,
  field: string,
  issues: string[],
): AvailabilityReport | null {
  const record = exactObject(value, field, AVAILABILITY_REPORT_FIELDS, issues);

  if (!record) {
    return null;
  }

  const origin = provenance(record, field, issues);
  const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
  const availability = oneOf(
    record.availability,
    `${field}.availability`,
    REPORTED_AVAILABILITIES,
    issues,
  );
  const summary = text(record.summary, `${field}.summary`, issues);

  return origin && playerId !== null && availability && summary !== null
    ? { ...origin, playerId, availability, summary }
    : null;
}

export function playerDateOfBirth(
  value: unknown,
  field: string,
  issues: string[],
): PlayerDateOfBirth | null {
  const record = exactObject(value, field, DATE_OF_BIRTH_FIELDS, issues);

  if (!record) {
    return null;
  }

  const origin = provenance(record, field, issues);
  const playerId = requiredId(record.playerId, `${field}.playerId`, issues);
  const dateOfBirth = isoDate(
    record.dateOfBirth,
    `${field}.dateOfBirth`,
    issues,
  );

  if (!origin || playerId === null || dateOfBirth === null) {
    return null;
  }

  const { minAge, maxAge } = RECRUITMENT_EVIDENCE_LIMITS;
  const age = ageOn(dateOfBirth, origin.asOfDate);

  if (age < minAge || age > maxAge) {
    issues.push(
      `${field}.dateOfBirth must give an age from ${minAge} to ${maxAge} on asOfDate`,
    );
    return null;
  }

  return { ...origin, playerId, dateOfBirth };
}
