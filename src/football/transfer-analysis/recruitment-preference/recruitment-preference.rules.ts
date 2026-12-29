import type { Cited } from '../feasibility/transfer-feasibility.dto.js';
import {
  citeBySource,
  MAX_CITED_RECORDS,
  mostRecentFirst,
  used,
} from '../feasibility/transfer-feasibility.rules.js';
import { ageOn } from '../recruitment-evidence/player-age.js';
import type { RecruitmentEvidence } from '../recruitment-evidence/recruitment-evidence.service.js';
import type { PlayerDateOfBirth } from '../recruitment-evidence/recruitment-evidence.types.js';
import { roundScore } from '../scoring/suitability-profiles.js';
import type { ClubRecruitmentProfile } from './club-recruitment-profile.js';
import type {
  AgeGap,
  PlayerAgeAssessment,
  PreferenceAdjustment,
  RecruitmentPreferenceAssessment,
} from './recruitment-preference.dto.js';

/*
 * The rules behind a recruitment preference. Pure, and shared by the
 * selection that applies them and the runtime validation that checks them.
 *
 * They are part of the ranking policy: change RECRUITMENT_RANKING_POLICY's
 * version with any change here.
 */

/**
 * HEURISTIC, NOT CALIBRATED.
 *
 * - maxPoints: largest adjustment at full strength, on the 0-100 scale of the
 *   suitability score. Two players can so be moved at most 10 points relative
 *   to each other, and only within a tier.
 * - yearsToNeutral: years outside the preferred range at which the raise has
 *   shrunk to nothing. It then turns into a deduction at the same rate, which
 *   reaches its limit at twice that distance.
 */
export const AGE_PREFERENCE_RULES = {
  maxPoints: 5,
  yearsToNeutral: 2,
} as const;

// --- Age ---------------------------------------------------------------------

/**
 * A source's latest date of birth replaces its own earlier ones; different
 * sources stand side by side. It does not go stale.
 */
export function citeDatesOfBirth(
  records: readonly PlayerDateOfBirth[],
  assessedOn: string,
): Cited<PlayerDateOfBirth>[] {
  return citeBySource(records, assessedOn, Number.POSITIVE_INFINITY);
}

/**
 * Judged on every record held. Where there are too many to quote, those used
 * come first, led by one for each date, so that a conflict is always quoted.
 */
function quotedDatesOfBirth(
  records: readonly PlayerDateOfBirth[],
  assessedOn: string,
): Cited<PlayerDateOfBirth>[] {
  const cited = citeDatesOfBirth(mostRecentFirst(records), assessedOn);

  if (cited.length <= MAX_CITED_RECORDS) {
    return cited;
  }

  const current = used(cited);
  const oneOfEach = current.filter(
    (item, index) =>
      current.findIndex((other) => other.dateOfBirth === item.dateOfBirth) ===
      index,
  );

  return [...new Set([...oneOfEach, ...current, ...cited])].slice(
    0,
    MAX_CITED_RECORDS,
  );
}

export function ageFinding(
  evidence: readonly Cited<PlayerDateOfBirth>[],
  assessedOn: string,
  gap: Extract<AgeGap, 'lookup_failed'> | null,
): Pick<PlayerAgeAssessment, 'status' | 'reason' | 'years' | 'dateOfBirth'> {
  const dates = new Set(used(evidence).map((item) => item.dateOfBirth));
  const [dateOfBirth] = dates;

  if (gap === null && dates.size === 1) {
    return {
      status: 'known',
      reason: null,
      years: ageOn(dateOfBirth, assessedOn),
      dateOfBirth,
    };
  }

  return {
    status: 'unknown',
    reason:
      gap ??
      (dates.size > 1
        ? 'conflicting_evidence'
        : evidence.length > 0
          ? 'no_current_evidence'
          : 'no_evidence'),
    years: null,
    dateOfBirth: null,
  };
}

function ageAssessment(
  playerId: string,
  { status, assessedOn, records }: RecruitmentEvidence,
): PlayerAgeAssessment {
  const evidence = quotedDatesOfBirth(
    records.datesOfBirth.filter((item) => item.playerId === playerId),
    assessedOn,
  );
  const finding = ageFinding(
    evidence,
    assessedOn,
    status === 'failed' ? 'lookup_failed' : null,
  );
  const sources = [...new Set(used(evidence).map((item) => item.source))];
  const statement = () => {
    switch (finding.reason) {
      case null:
        return `Aged ${finding.years} on ${assessedOn}. The age is calculated from the date of birth ${finding.dateOfBirth} given by ${sources.join(', ')}.`;
      case 'no_evidence':
        return 'The age is unknown: no date of birth is held. None is estimated.';
      case 'no_current_evidence':
        return 'The age is unknown: every date of birth held is dated after the assessment. None is estimated.';
      case 'conflicting_evidence':
        return `The age is unknown: sources give different dates of birth (${used(
          evidence,
        )
          .map((item) => `${item.dateOfBirth} by ${item.source}`)
          .join('; ')}), and none is preferred.`;
      case 'lookup_failed':
        return 'The age is unknown: the recruitment evidence could not be read, which is a technical failure.';
    }
  };

  return { ...finding, statement: statement(), evidence };
}

// --- Adjustment --------------------------------------------------------------

/**
 * Within the preferred range the full limit is added. Each year outside it
 * takes the same amount off, down to the negative limit. An unknown age is
 * neutral: neither raised like a preferred one nor lowered.
 */
export function preferenceAdjustment(
  profile: ClubRecruitmentProfile | null,
  years: number | null,
  suitabilityScore: number,
): Omit<PreferenceAdjustment, 'statement'> {
  const none = {
    yearsOutsideRange: null,
    limitPoints: 0,
    points: 0,
    rankingScore: suitabilityScore,
  };

  if (!profile) {
    return { reason: 'no_profile', ...none };
  }

  if (!profile.enabled) {
    return { reason: 'profile_disabled', ...none };
  }

  const { preferredMinAge, preferredMaxAge, strength } = profile.agePreference;
  const { maxPoints, yearsToNeutral } = AGE_PREFERENCE_RULES;
  const limitPoints = roundScore(maxPoints * strength);

  if (years === null) {
    return { reason: 'age_unknown', ...none, limitPoints };
  }

  const below = Math.max(0, preferredMinAge - years);
  const above = Math.max(0, years - preferredMaxAge);
  const share = Math.max(-1, 1 - (below + above) / yearsToNeutral);
  const size = roundScore(limitPoints * Math.abs(share));
  // Never -0, which JSON would turn into 0.
  const points = share < 0 && size > 0 ? -size : size;

  return {
    reason:
      below > 0
        ? 'age_below_range'
        : above > 0
          ? 'age_above_range'
          : 'age_within_range',
    yearsOutsideRange: below + above,
    limitPoints,
    points,
    // Left exactly as it is without an adjustment.
    rankingScore:
      points === 0 ? suitabilityScore : roundScore(suitabilityScore + points),
  };
}

function adjustmentStatement(
  profile: ClubRecruitmentProfile | null,
  years: number | null,
  score: number,
  adjustment: Omit<PreferenceAdjustment, 'statement'>,
): string {
  if (!profile) {
    return 'No recruitment profile is configured for the club, so no preference is applied.';
  }

  if (!profile.enabled) {
    return `The configured recruitment profile "${profile.name}" is disabled, so no preference is applied.`;
  }

  const { preferredMinAge, preferredMaxAge } = profile.agePreference;
  const { points, limitPoints, rankingScore, yearsOutsideRange } = adjustment;
  const assumed = `The configured recruitment profile "${profile.name}" assumes a preference for ages ${preferredMinAge} to ${preferredMaxAge}.`;

  if (years === null) {
    return `${assumed} The player's age is unknown, so the order is adjusted neither for nor against them.`;
  }

  const place =
    yearsOutsideRange === 0
      ? `At ${years} the player is within that range`
      : `At ${years} the player is ${yearsOutsideRange} ${yearsOutsideRange === 1 ? 'year' : 'years'} ${adjustment.reason === 'age_below_range' ? 'below' : 'above'} that range`;
  const effect =
    points === 0
      ? `which leaves the ranking score at ${rankingScore}`
      : `which ${points > 0 ? 'raises' : 'lowers'} the score used for ordering within the tier by ${Math.abs(points)} points, from ${score} to ${rankingScore}`;

  return `${assumed} ${place}, ${effect}. The limit is ${limitPoints} points either way, and the suitability score stays ${score}.`;
}

// --- Assessment --------------------------------------------------------------

export function assessRecruitmentPreference({
  profile,
  playerId,
  suitabilityScore,
  evidence,
}: {
  profile: ClubRecruitmentProfile | null;
  playerId: string;
  suitabilityScore: number;
  evidence: RecruitmentEvidence;
}): RecruitmentPreferenceAssessment {
  const age = ageAssessment(playerId, evidence);
  const adjustment = preferenceAdjustment(profile, age.years, suitabilityScore);

  return {
    assessedOn: evidence.assessedOn,
    profile: profile && structuredClone(profile),
    age,
    adjustment: {
      ...adjustment,
      statement: adjustmentStatement(
        profile,
        age.years,
        suitabilityScore,
        adjustment,
      ),
    },
    limitations: preferenceLimitations(profile),
  };
}

export function preferenceLimitations(
  profile: ClubRecruitmentProfile | null,
): string[] {
  return [
    'A recruitment profile is a configured assumption, not a verified strategy of the club.',
    'A preference only orders players within a feasibility tier. It changes no suitability score and no tier, and excludes nobody.',
    ...(profile?.agePreference.rationale === 'resale_proxy'
      ? [
          'Age is used here only as a proxy for resale potential. No future price, fee or probability is estimated.',
        ]
      : []),
  ];
}
