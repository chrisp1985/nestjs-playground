import {
  boundedInteger,
  oneOf,
  requiredId,
} from '../../recruitment/transfer-candidate.validation.js';
import {
  boundedNumber,
  exactObject,
  list,
  text,
  unique,
} from '../transfer-analysis.validation-primitives.js';

/*
 * What a club is assumed to prefer in a recruit. Somebody configures a
 * profile; it is NOT a verified strategy of the club, and nothing derives one
 * from data. A club without a profile is ranked without any preference.
 *
 * The JSON format of the file is:
 *
 *   { "formatVersion": 1, "profiles": [ClubRecruitmentProfile, ...] }
 *
 * Validated strictly and as a whole, like the recruitment evidence file.
 */

/**
 * Why an age range is preferred. It only changes how the preference is
 * described, never its size.
 *
 * - resale_proxy: age stands in for resale potential. A proxy and no more: no
 *   future price, fee or probability follows from it.
 * - experience: the club is assumed to want players of a certain experience.
 * - not_stated: the profile gives no reason.
 */
export const AGE_PREFERENCE_RATIONALES = [
  'resale_proxy',
  'experience',
  'not_stated',
] as const;

export type AgePreferenceRationale = (typeof AGE_PREFERENCE_RATIONALES)[number];

export interface AgePreference {
  /** Completed years, both inclusive. */
  preferredMinAge: number;
  preferredMaxAge: number;
  /**
   * Share of the largest adjustment the ranking policy allows, 0.1 to 1. Set
   * `enabled` to false for no preference at all.
   */
  strength: number;
  rationale: AgePreferenceRationale;
}

export interface ClubRecruitmentProfile {
  profileId: string;
  /** Change it with any change to the profile, so results can be traced. */
  version: string;
  clubId: string;
  name: string;
  /** A disabled profile is reported, but adjusts nothing. */
  enabled: boolean;
  agePreference: AgePreference;
}

export const RECRUITMENT_PROFILE_LIMITS = {
  maxProfiles: 10_000,
  maxNameLength: 150,
  minAge: 15,
  maxAge: 45,
  minStrength: 0.1,
  maxStrength: 1,
} as const;

const MAX_REPORTED_ISSUES = 10;

export class InvalidRecruitmentProfilesError extends Error {
  constructor(readonly issues: readonly string[]) {
    const more = issues.length - MAX_REPORTED_ISSUES;

    super(
      `Invalid recruitment profiles: ${issues.slice(0, MAX_REPORTED_ISSUES).join('; ')}${more > 0 ? ` (and ${more} more)` : ''}`,
    );
    this.name = 'InvalidRecruitmentProfilesError';
  }
}

export function parseRecruitmentProfilesFile(
  input: unknown,
): ClubRecruitmentProfile[] {
  const issues: string[] = [];
  const file = exactObject(
    input,
    'file',
    ['formatVersion', 'profiles'] as const,
    issues,
  );

  if (file && file.formatVersion !== 1) {
    issues.push('formatVersion must be 1');
  }

  const profiles =
    file &&
    list(
      file.profiles,
      'profiles',
      0,
      RECRUITMENT_PROFILE_LIMITS.maxProfiles,
      issues,
      clubRecruitmentProfile,
    );

  if (profiles) {
    // Two profiles of one club would leave open which one applies.
    for (const key of ['profileId', 'clubId'] as const) {
      unique(
        profiles.map((profile) => profile[key]),
        'profiles',
        key,
        issues,
      );
    }
  }

  if (!profiles || issues.length > 0) {
    throw new InvalidRecruitmentProfilesError(issues);
  }

  return profiles;
}

/** Also used to validate the profile quoted in a stored result. */
export function clubRecruitmentProfile(
  value: unknown,
  field: string,
  issues: string[],
): ClubRecruitmentProfile | null {
  const record = exactObject(
    value,
    field,
    [
      'profileId',
      'version',
      'clubId',
      'name',
      'enabled',
      'agePreference',
    ] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const { maxNameLength } = RECRUITMENT_PROFILE_LIMITS;
  const profileId = requiredId(record.profileId, `${field}.profileId`, issues);
  const version = requiredId(record.version, `${field}.version`, issues);
  const clubId = requiredId(record.clubId, `${field}.clubId`, issues);
  const name = text(record.name, `${field}.name`, issues);
  const preference = agePreference(
    record.agePreference,
    `${field}.agePreference`,
    issues,
  );
  const { enabled } = record;

  if (typeof enabled !== 'boolean') {
    issues.push(`${field}.enabled must be a boolean`);
    return null;
  }

  if (name !== null && name.length > maxNameLength) {
    issues.push(`${field}.name must have at most ${maxNameLength} characters`);
    return null;
  }

  return profileId !== null &&
    version !== null &&
    clubId !== null &&
    name !== null &&
    preference
    ? { profileId, version, clubId, name, enabled, agePreference: preference }
    : null;
}

function agePreference(
  value: unknown,
  field: string,
  issues: string[],
): AgePreference | null {
  const record = exactObject(
    value,
    field,
    ['preferredMinAge', 'preferredMaxAge', 'strength', 'rationale'] as const,
    issues,
  );

  if (!record) {
    return null;
  }

  const { minAge, maxAge, minStrength, maxStrength } =
    RECRUITMENT_PROFILE_LIMITS;
  const [preferredMinAge, preferredMaxAge] = (
    ['preferredMinAge', 'preferredMaxAge'] as const
  ).map((key) =>
    boundedInteger(record[key], `${field}.${key}`, minAge, maxAge, issues),
  );
  const strength = boundedNumber(
    record.strength,
    `${field}.strength`,
    minStrength,
    maxStrength,
    issues,
  );
  const rationale = oneOf(
    record.rationale,
    `${field}.rationale`,
    AGE_PREFERENCE_RATIONALES,
    issues,
  );

  if (
    preferredMinAge === null ||
    preferredMaxAge === null ||
    strength === null ||
    !rationale
  ) {
    return null;
  }

  if (preferredMinAge > preferredMaxAge) {
    issues.push(`${field}.preferredMinAge must not exceed preferredMaxAge`);
    return null;
  }

  return { preferredMinAge, preferredMaxAge, strength, rationale };
}
