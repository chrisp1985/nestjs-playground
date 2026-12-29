import type { Cited } from '../feasibility/transfer-feasibility.dto.js';
import type { PlayerDateOfBirth } from '../recruitment-evidence/recruitment-evidence.types.js';
import type { ClubRecruitmentProfile } from './club-recruitment-profile.js';

/*
 * How the recruiting club's configured profile bears on one player: the age
 * evidence, and the bounded adjustment that follows. Calculated by the
 * application; the LLM is only told of it.
 *
 * Separate from `feasibility`: a preference says nothing about whether a
 * transfer could be made, never changes a tier and never excludes anybody.
 */

// --- Age ---------------------------------------------------------------------

/**
 * Why an age is unknown.
 *
 * - no_evidence: no date of birth is held.
 * - no_current_evidence: every one held is dated after the assessment.
 * - conflicting_evidence: sources give different dates of birth. None is
 *   preferred, even where they would give the same age.
 * - lookup_failed: the evidence could not be read; a technical failure.
 */
export const AGE_GAPS = [
  'no_evidence',
  'no_current_evidence',
  'conflicting_evidence',
  'lookup_failed',
] as const;

export type AgeGap = (typeof AGE_GAPS)[number];

export interface PlayerAgeAssessment {
  status: 'known' | 'unknown';
  /** Set exactly when unknown. */
  reason: AgeGap | null;
  /** Completed years on `assessedOn`; null when unknown, never estimated. */
  years: number | null;
  /** The date all sources used agree on; null when unknown. */
  dateOfBirth: string | null;
  statement: string;
  evidence: Cited<PlayerDateOfBirth>[];
}

// --- Adjustment --------------------------------------------------------------

export const PREFERENCE_REASONS = [
  'no_profile',
  'profile_disabled',
  'age_unknown',
  'age_within_range',
  'age_below_range',
  'age_above_range',
] as const;

export type PreferenceReason = (typeof PREFERENCE_REASONS)[number];

export interface PreferenceAdjustment {
  reason: PreferenceReason;
  /** Years outside the preferred range; null unless an age was compared. */
  yearsOutsideRange: number | null;
  /** Largest adjustment this profile allows, either way; 0 without one. */
  limitPoints: number;
  /** Added to the suitability score for ordering only; 0 for none. */
  points: number;
  /**
   * What orders the player within the tier: suitability score plus points.
   * Not a percentage: it may lie below 0 or above 100.
   */
  rankingScore: number;
  statement: string;
}

export interface RecruitmentPreferenceAssessment {
  /** UTC date the age is calculated for, YYYY-MM-DD. */
  assessedOn: string;
  /** The profile as it was configured; null when the club has none. */
  profile: ClubRecruitmentProfile | null;
  age: PlayerAgeAssessment;
  adjustment: PreferenceAdjustment;
  /** At least one. */
  limitations: string[];
}
