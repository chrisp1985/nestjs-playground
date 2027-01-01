import { Inject, Injectable } from '@nestjs/common';
import {
  ApiFootballRequestBudget,
  type RequestAllowance,
} from '../api-football-request-budget.js';
import { ApiFootballClient, teamPlayersPage } from '../api-football.client.js';
import { ApiFootballError } from '../api-football.errors.js';
import type {
  ApiFootballSquadPlayer,
  ApiFootballTeamPlayer,
  ApiFootballTeamPlayerPages,
  ApiFootballTeamTransfers,
  ApiFootballTransfer,
  Observed,
} from '../api-football.types.js';
import { IdentityMappingRepository } from '../identity/identity-mapping.repository.js';
import {
  IdentityMappingError,
  MAPPING_STATUSES,
} from '../identity/identity-mapping.types.js';
import { realDate, transferEntries } from '../ingestion/evidence.mapper.js';
import {
  compareWithApproved,
  type ApprovedComparison,
} from './approved-comparison.js';
import { compareSquad, type SquadComparison } from './squad-comparison.js';

/** Players shown of each listing; the rest is only counted. */
export const DIAGNOSTIC_SAMPLE_SIZE = 3;

export interface TeamListingDiagnosticOptions {
  clubId: string;
  season: number;
  /** Shown in full, if listed; null for nobody. */
  providerPlayerId: number | null;
  allowance: RequestAllowance;
  /** Checks the mapping only: sends no request. */
  dryRun: boolean;
}

export interface TeamListingDiagnostic {
  dryRun: boolean;
  club: { clubId: string; name: string; providerClubId: string };
  season: number;
  /** Null when it was not read; see the failures. */
  teamTransfers: ReturnType<typeof summarizeTransfers> | null;
  teamPlayers: ReturnType<typeof summarizePlayers> | null;
  /** Null unless both were read. */
  playersInBoth: number | null;
  failures: { listing: 'transfers' | 'players'; reason: string }[];
  requests: RequestUse;
}

interface RequestUse {
  used: number;
  runLimit: number;
  remainingToday: number;
  dailyLimit: number;
}

export interface SquadDiagnostic {
  dryRun: boolean;
  club: TeamListingDiagnostic['club'];
  /** Players whose latest ingested lineup was for the club. */
  canonicalPlayers: number;
  /** Null when it was not read; see the failures. */
  squad: ReturnType<typeof summarizeSquad> | null;
  comparison: SquadComparison | null;
  failures: { listing: 'squad'; reason: string }[];
  requests: RequestUse;
}

export interface ProfilesDiagnostic {
  dryRun: boolean;
  club: TeamListingDiagnostic['club'];
  season: number;
  /** The most that can be sent; retries use up the same allowance. */
  plan: { maxRequests: number; pagesWithoutRetries: string[] };
  /** Players whose latest ingested lineup was for the club. */
  canonicalPlayers: number;
  approvedMappings: { total: number; atClub: number };
  /** Null in a dry run. */
  profiles: ReturnType<typeof summarizeProfiles> | null;
  comparison: ApprovedComparison | null;
  failures: { listing: 'profiles'; reason: string }[];
  requests: RequestUse;
}

/**
 * Shows what API-Football lists for one club, to judge whether evidence could
 * be ingested from it. Has no access to the evidence tables, and only reads
 * mappings. The one thing it leaves behind is its entries in the request ledger.
 */
@Injectable()
export class TeamListingDiagnosticService {
  constructor(
    @Inject(ApiFootballClient)
    private readonly client: Pick<
      ApiFootballClient,
      'getTeamPlayers' | 'getTeamTransfers' | 'getSquad' | 'inspectTeamPlayers'
    >,
    @Inject(ApiFootballRequestBudget)
    private readonly budget: Pick<
      ApiFootballRequestBudget,
      'remaining' | 'dailyLimit'
    >,
    @Inject(IdentityMappingRepository)
    private readonly mappings: Pick<
      IdentityMappingRepository,
      'list' | 'findUnmappedPlayers'
    >,
  ) {}

  async inspect({
    clubId,
    season,
    providerPlayerId,
    allowance,
    dryRun,
  }: TeamListingDiagnosticOptions): Promise<TeamListingDiagnostic> {
    const club = await this.approvedClub(clubId);
    const teamId = Number(club.providerClubId);
    const failures: TeamListingDiagnostic['failures'] = [];
    let stopped = dryRun;
    const read = async <T>(
      listing: 'transfers' | 'players',
      request: () => Promise<T>,
    ): Promise<T | null> => {
      if (stopped) {
        return null;
      }

      try {
        return await request();
      } catch (error: unknown) {
        if (!(error instanceof ApiFootballError)) {
          throw error;
        }

        failures.push({ listing, reason: error.message });
        stopped = error.stopsRun;

        return null;
      }
    };

    // Transfers first: they take fewer pages, and are the less documented.
    const transfers = await read('transfers', () =>
      this.client.getTeamTransfers(teamId, allowance),
    );
    const players = await read('players', () =>
      this.client.getTeamPlayers(teamId, season, allowance),
    );
    const listed = new Set(players?.data.map(({ id }) => id));

    return {
      dryRun,
      club,
      season,
      teamTransfers:
        transfers && summarizeTransfers(transfers, providerPlayerId),
      teamPlayers:
        players && summarizePlayers(players, teamId, providerPlayerId),
      playersInBoth:
        transfers && players
          ? transfers.data.players.filter(({ playerId }) =>
              listed.has(playerId),
            ).length
          : null,
      failures,
      requests: await this.requestUse(allowance),
    };
  }

  /** The current squad, and who of it the identity rules would suggest. */
  async inspectSquad({
    clubId,
    allowance,
    dryRun,
  }: Omit<
    TeamListingDiagnosticOptions,
    'season' | 'providerPlayerId'
  >): Promise<SquadDiagnostic> {
    const club = await this.approvedClub(clubId);
    // Read before the request, which a failure here would waste.
    const players = await this.mappings.findUnmappedPlayers({
      clubIds: [clubId],
      playerIds: null,
      includeApproved: true,
    });
    const stored = await this.mappings.list('player', MAPPING_STATUSES);
    const failures: SquadDiagnostic['failures'] = [];
    let squad: Observed<ApiFootballSquadPlayer[]> | null = null;

    if (!dryRun) {
      try {
        squad = await this.client.getSquad(
          Number(club.providerClubId),
          allowance,
        );
      } catch (error: unknown) {
        if (!(error instanceof ApiFootballError)) {
          throw error;
        }

        failures.push({ listing: 'squad', reason: error.message });
      }
    }

    return {
      dryRun,
      club,
      canonicalPlayers: players.length,
      squad: squad && summarizeSquad(squad),
      comparison: squad && compareSquad(players, squad, stored),
      failures,
      requests: await this.requestUse(allowance),
    };
  }

  /** The players of a season, against the approved mappings. */
  async inspectProfiles({
    clubId,
    season,
    allowance,
    dryRun,
  }: Omit<
    TeamListingDiagnosticOptions,
    'providerPlayerId'
  >): Promise<ProfilesDiagnostic> {
    const club = await this.approvedClub(clubId);
    const teamId = Number(club.providerClubId);
    // Read before any request, which a failure here would waste.
    const players = await this.mappings.findUnmappedPlayers({
      clubIds: [clubId],
      playerIds: null,
      includeApproved: true,
    });
    const approved = await this.mappings.list('player', ['approved']);
    const atClub = new Set(players.map(({ playerId }) => playerId));
    const found = dryRun
      ? null
      : await this.client.inspectTeamPlayers(teamId, season, allowance);
    const failure = found?.data.failure ?? null;

    return {
      dryRun,
      club,
      season,
      plan: {
        maxRequests: allowance.limit,
        pagesWithoutRetries: Array.from(
          { length: allowance.limit },
          (_, index) => teamPlayersPage(teamId, season, index + 1),
        ),
      },
      canonicalPlayers: players.length,
      approvedMappings: {
        total: approved.length,
        atClub: approved.filter(({ canonicalId }) => atClub.has(canonicalId))
          .length,
      },
      profiles: found && summarizeProfiles(found, teamId),
      comparison: found && compareWithApproved(approved, atClub, found.data),
      failures:
        failure === null ? [] : [{ listing: 'profiles', reason: failure }],
      requests: await this.requestUse(allowance),
    };
  }

  private async approvedClub(
    clubId: string,
  ): Promise<TeamListingDiagnostic['club']> {
    const [mapping] = await this.mappings.list('club', ['approved'], [clubId]);

    if (!mapping) {
      throw new IdentityMappingError(
        `club ${clubId} has no approved API-Football mapping`,
      );
    }

    return {
      clubId,
      name: mapping.canonicalName,
      providerClubId: mapping.providerId,
    };
  }

  private async requestUse(allowance: RequestAllowance): Promise<RequestUse> {
    return {
      used: allowance.used,
      runLimit: allowance.limit,
      remainingToday: await this.budget.remaining(),
      dailyLimit: this.budget.dailyLimit,
    };
  }
}

function summarizeProfiles(
  { endpoint, observedAt, data }: Observed<ApiFootballTeamPlayerPages>,
  teamId: number,
) {
  const {
    requestedPlayer: _,
    sample: __,
    ...counts
  } = summarizePlayers(
    { endpoint, observedAt, data: data.players },
    teamId,
    null,
  );

  return {
    ...counts,
    pages: data.pages,
    /** Of the listing. Not that the listing has the whole squad. */
    allPagesRead: data.allPagesRead,
    // All of them: nothing is stored, so this is the only record of the run.
    list: data.players.map(
      ({ id, name, birthDate, conflictingBirthDates, photoUrl }) => ({
        id,
        name,
        birthDate,
        conflictingBirthDates,
        photoUrl,
      }),
    ),
  };
}

function summarizeSquad({
  endpoint,
  observedAt,
  data,
}: Observed<ApiFootballSquadPlayer[]>) {
  const count = (matches: (player: ApiFootballSquadPlayer) => boolean) =>
    data.filter(matches).length;

  return {
    endpoint,
    observedAt,
    entries: data.length,
    players: new Set(data.map(({ id }) => id)).size,
    withShirtNumber: count(({ shirtNumber }) => shirtNumber !== null),
    withAge: count(({ age }) => age !== null),
    withPhoto: count(({ photoUrl }) => photoUrl !== null),
    withDateOfBirth: count(({ birthDate }) => realDate(birthDate) !== null),
    /** Every field that had a value for at least one player. */
    providedFields: [
      ...new Set(data.flatMap(({ providedFields }) => providedFields)),
    ].toSorted(),
    list: data.map(({ id, name, shirtNumber, age }) => ({
      id,
      name,
      shirtNumber,
      age,
    })),
  };
}

function summarizeTransfers(
  {
    endpoint,
    observedAt,
    data: { teamId, coverage, players },
  }: Observed<ApiFootballTeamTransfers>,
  providerPlayerId: number | null,
) {
  const transfers = players.flatMap(({ observations }) =>
    observations.map(({ transfer }) => transfer),
  );
  const involvesClub = ({ from, to }: ApiFootballTransfer) =>
    from.id === teamId || to.id === teamId;
  const dates = transfers
    .flatMap(({ date }) => realDate(date) ?? [])
    .toSorted();

  return {
    endpoint,
    observedAt,
    coverage,
    players: players.length,
    playersWithoutTransfers: players.filter(
      ({ observations }) => observations.length === 0,
    ).length,
    transfers: transfers.length,
    /** Entries that repeat another one of the same player. */
    repeated:
      transfers.length -
      players.reduce(
        (sum, { observations }) =>
          sum +
          transferEntries(observations.map(({ transfer }) => transfer)).length,
        0,
      ),
    involvingClub: transfers.filter(involvesClub).length,
    /** Any at all show that the listing goes beyond the club's own moves. */
    notInvolvingClub: transfers.filter((item) => !involvesClub(item)).length,
    withoutRealDate: transfers.length - dates.length,
    withoutDestinationId: transfers.filter(({ to }) => to.id === null).length,
    earliestDate: dates.at(0) ?? null,
    latestDate: dates.at(-1) ?? null,
    /** Null when not listed, or nobody was asked for. */
    requestedPlayer:
      players.find(({ playerId }) => playerId === providerPlayerId) ?? null,
    sample: players.slice(0, DIAGNOSTIC_SAMPLE_SIZE),
  };
}

function summarizePlayers(
  { endpoint, observedAt, data }: Observed<ApiFootballTeamPlayer[]>,
  teamId: number,
  providerPlayerId: number | null,
) {
  const count = (matches: (player: ApiFootballTeamPlayer) => boolean) =>
    data.filter(matches).length;

  return {
    endpoint,
    observedAt,
    players: data.length,
    listedRepeatedly: count(({ sources }) => sources.length > 1),
    withDateOfBirth: count(({ birthDate }) => realDate(birthDate) !== null),
    conflictingDatesOfBirth: count(
      ({ conflictingBirthDates }) => conflictingBirthDates.length > 0,
    ),
    withPhoto: count(({ photoUrl }) => photoUrl !== null),
    /** Their statistics do not name the club that was asked for. */
    notShownAtClub: count(
      ({ statisticsTeamIds }) => !statisticsTeamIds.includes(teamId),
    ),
    /** Null when not listed, or nobody was asked for. */
    requestedPlayer: data.find(({ id }) => id === providerPlayerId) ?? null,
    sample: data.slice(0, DIAGNOSTIC_SAMPLE_SIZE),
  };
}
