export const MAPPED_ENTITIES = ['player', 'club'] as const;

export type MappedEntity = (typeof MAPPED_ENTITIES)[number];

export const MAPPING_STATUSES = [
  'suggested',
  'ambiguous',
  'approved',
  'rejected',
] as const;

export type MappingStatus = (typeof MAPPING_STATUSES)[number];

/** A provider entity that may be a canonical player or club. */
export interface MappingCandidate {
  canonicalId: string;
  providerId: string;
  providerName: string | null;
  /**
   * Whether something other than the name points to the same entity. Without
   * it a candidate is always ambiguous.
   */
  corroborated: boolean;
  /** What was compared, for the reviewer. */
  evidence: Record<string, unknown>;
}

export interface IdentityMapping {
  canonicalId: string;
  canonicalName: string;
  providerId: string;
  providerName: string | null;
  status: MappingStatus;
  evidence: Record<string, unknown>;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  /** When the row was last written, for an open one by a suggestion run. */
  updatedAt: Date;
}

export interface MappingReview {
  entity: MappedEntity;
  canonicalId: string;
  providerId: string;
  reviewedBy: string;
  note: string | null;
}

/** A review that cannot be recorded as asked. */
export class IdentityMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentityMappingError';
  }
}

/** A canonical club, and the countries of the leagues it was observed in. */
export interface CanonicalClub {
  clubId: string;
  name: string;
  countries: string[];
}

/** A canonical player with their most recent observed club. */
export interface CanonicalPlayer {
  playerId: string;
  name: string;
  clubId: string;
  clubName: string;
  shirtNumber: string | null;
}
