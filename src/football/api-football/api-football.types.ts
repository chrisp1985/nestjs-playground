/** How this provider is named in the database and in record ids. */
export const API_FOOTBALL_PROVIDER = 'api-football';

/** How it is named as the source of evidence, in reports. */
export const API_FOOTBALL_SOURCE = 'API-Football';

/*
 * The validated parts of API-Football v3 responses that are used. Whatever
 * the provider leaves out or gives as null is null here, never a default.
 */

export interface ApiFootballTeam {
  id: number;
  name: string;
  country: string | null;
  national: boolean;
}

export interface ApiFootballPlayerProfile {
  id: number;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  /** As given; not necessarily a real date. */
  birthDate: string | null;
  photoUrl: string | null;
}

export interface ApiFootballSquadPlayer {
  id: number;
  name: string;
  shirtNumber: number | null;
}

export interface ApiFootballTransferClub {
  id: number | null;
  name: string | null;
  logoUrl: string | null;
}

export interface ApiFootballTransfer {
  /** As given; not necessarily a real date. */
  date: string | null;
  /** As given: "Loan", "Free", "N/A", or a fee such as "€ 10M". */
  type: string | null;
  from: ApiFootballTransferClub;
  to: ApiFootballTransferClub;
}

export interface ApiFootballTransferHistory {
  /** When the provider says it last updated the history. */
  updatedAt: Date | null;
  transfers: ApiFootballTransfer[];
}

/** A response and the request it answers, for provenance. */
export interface Observed<T> {
  /** Path and query, e.g. "/transfers?player=35845". */
  endpoint: string;
  observedAt: Date;
  data: T;
}
