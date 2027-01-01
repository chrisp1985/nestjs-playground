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
  /** In years, when the provider last updated it: no date of birth. */
  age: number | null;
  photoUrl: string | null;
  /** Not documented for squads; read in case it is there. */
  birthDate: string | null;
  /** Names of the fields that came with a value, used here or not. */
  providedFields: string[];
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

/** One page of a team listing, as the source of what was read from it. */
export interface ApiFootballPageSource {
  /** Path and query of the page, e.g. "/players?team=42&season=2025&page=2". */
  endpoint: string;
  observedAt: Date;
}

/** One player of a team and season, however often the listing repeats them. */
export interface ApiFootballTeamPlayer extends ApiFootballPlayerProfile {
  /** Null, too, when the listing contradicts itself; see the next field. */
  birthDate: string | null;
  /** The dates given when there are several; otherwise empty. */
  conflictingBirthDates: string[];
  /** Teams named in the player's statistics; empty when none are. */
  statisticsTeamIds: number[];
  /** One for each entry about the player, so repeats can be counted. */
  sources: ApiFootballPageSource[];
}

/** What one page of a listing said about itself, before it was parsed. */
export interface ApiFootballPageReport {
  endpoint: string;
  /** Null when the provider did not say. */
  currentPage: number | null;
  totalPages: number | null;
  reportedResults: number | null;
  /** Entries the page really had. */
  entries: number;
}

/**
 * As much of a team's players as could be read, for diagnostics only: unlike
 * ApiFootballTeamPlayer[] from getTeamPlayers, it may be cut short.
 */
export interface ApiFootballTeamPlayerPages {
  pages: ApiFootballPageReport[];
  /**
   * Whether every page was read; null when the provider gave no page count,
   * or not the same one on every page.
   */
  allPagesRead: boolean | null;
  players: ApiFootballTeamPlayer[];
  /** Why reading stopped early; null when it did not. */
  failure: string | null;
}

/** One transfer out of a team listing, with the entry it was read from. */
export interface ApiFootballTransferObservation {
  transfer: ApiFootballTransfer;
  source: ApiFootballPageSource & {
    /** When the provider says it last updated the entry. */
    providerUpdatedAt: Date | null;
  };
}

export interface ApiFootballPlayerObservations {
  playerId: number;
  playerName: string | null;
  /** As listed, repeats included. May be empty. */
  observations: ApiFootballTransferObservation[];
}

/**
 * What the provider lists for a team. Deliberately not a set of
 * ApiFootballTransferHistory: the documentation does not say whether a team
 * listing has every transfer of a player, so none missing here is evidence
 * that there was none, and the latest here may not be the player's latest.
 */
export interface ApiFootballTeamTransfers {
  teamId: number;
  coverage: 'team_listing_not_verified_as_career_history';
  players: ApiFootballPlayerObservations[];
}

/** A response and the request it answers, for provenance. */
export interface Observed<T> {
  /** Path and query, e.g. "/transfers?player=35845". */
  endpoint: string;
  observedAt: Date;
  data: T;
}
