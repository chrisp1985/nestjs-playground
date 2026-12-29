import { Inject, Injectable } from '@nestjs/common';
import {
  ApiFootballRequestBudget,
  type RequestAllowance,
} from '../api-football-request-budget.js';
import { ApiFootballClient } from '../api-football.client.js';
import { ApiFootballError } from '../api-football.errors.js';
import type {
  ApiFootballPlayerProfile,
  ApiFootballTransferHistory,
  Observed,
} from '../api-football.types.js';
import { IdentityMappingRepository } from '../identity/identity-mapping.repository.js';
import {
  isPlausibleDateOfBirth,
  realDate,
  referenceTo,
  transferEntries,
  type TransferEntry,
} from './evidence.mapper.js';
import {
  EvidenceRepository,
  type MappedPlayer,
  type StoredOutcome,
} from './evidence.repository.js';

/** A profile and a transfer history. More only if they need retries or pages. */
export const REQUESTS_PER_PLAYER = 2;

export type RecordKind =
  'date_of_birth' | 'transfer' | 'player_photo' | 'club_badge';

/**
 * Each record has one outcome.
 *
 * - imported, updated: stored for the first time, or changed.
 * - skipped: nothing to do (unchanged), or nothing usable to store.
 * - ambiguous: stored for review, but the analysis cannot use it as it is.
 * - failed: could not be fetched.
 */
export type RecordOutcome =
  'imported' | 'updated' | 'skipped' | 'ambiguous' | 'failed';

export interface IngestionIssue {
  playerId: string;
  kind: RecordKind;
  outcome: RecordOutcome;
  reason: string;
}

export type PlayerOutcome =
  'ingested' | 'planned' | 'skipped' | 'ambiguous' | 'failed' | 'not_attempted';

export interface PlayerReport {
  playerId: string;
  name: string | null;
  providerPlayerId: string | null;
  outcome: PlayerOutcome;
  reason: string | null;
}

export interface IngestionSummary {
  dryRun: boolean;
  players: PlayerReport[];
  records: Record<RecordOutcome, number>;
  issues: IngestionIssue[];
  requests: {
    /** The least this selection needs; retries come on top. */
    estimated: number;
    used: number;
    runLimit: number;
    remainingToday: number;
    dailyLimit: number;
  };
  stoppedEarly: string | null;
}

export interface IngestionOptions {
  /** Null for the approved players ingested longest ago. */
  playerIds: string[] | null;
  limit: number;
  /** Ingested more recently than this, a player is skipped. */
  minAgeHours: number;
  allowance: RequestAllowance;
  /** Plans only: neither requests nor writes. */
  dryRun: boolean;
}

/**
 * Ingests dates of birth, transfer histories and images for players with an
 * approved mapping, and nobody else. Players are stored one at a time, so a
 * run that is cut short keeps what it has, and the next one goes on from there.
 */
@Injectable()
export class ApiFootballIngestionService {
  constructor(
    @Inject(ApiFootballClient)
    private readonly client: Pick<
      ApiFootballClient,
      'getPlayerProfile' | 'getTransferHistory'
    >,
    @Inject(ApiFootballRequestBudget)
    private readonly budget: Pick<
      ApiFootballRequestBudget,
      'remaining' | 'dailyLimit'
    >,
    @Inject(EvidenceRepository)
    private readonly evidence: EvidenceRepository,
    @Inject(IdentityMappingRepository)
    private readonly mappings: Pick<IdentityMappingRepository, 'list'>,
  ) {}

  async ingest(options: IngestionOptions): Promise<IngestionSummary> {
    const { allowance, dryRun } = options;
    const { selected, reports } = await this.select(options);
    const log = new RecordLog();
    let stoppedEarly: string | null = null;

    for (const player of selected) {
      const report = (outcome: PlayerOutcome, reason: string | null = null) =>
        reports.push({
          playerId: player.playerId,
          name: player.name,
          providerPlayerId: player.providerPlayerId,
          outcome,
          reason,
        });

      if (dryRun) {
        report('planned');
        continue;
      }

      if (stoppedEarly === null && allowance.remaining < REQUESTS_PER_PLAYER) {
        stoppedEarly = `the ${allowance.limit} requests of this run do not cover another player`;
      }

      if (stoppedEarly !== null) {
        report('not_attempted', stoppedEarly);
        continue;
      }

      const errors = await this.ingestPlayer(player, allowance, log);

      report(
        errors.length > 0 ? 'failed' : 'ingested',
        errors.map(({ message }) => message).join('; ') || null,
      );
      stoppedEarly =
        errors.find((error) => error.stopsRun)?.message ?? stoppedEarly;
    }

    return {
      dryRun,
      players: reports,
      records: log.counts,
      issues: log.issues,
      requests: {
        estimated: selected.length * REQUESTS_PER_PLAYER,
        used: allowance.used,
        runLimit: allowance.limit,
        remainingToday: await this.budget.remaining(),
        dailyLimit: this.budget.dailyLimit,
      },
      stoppedEarly,
    };
  }

  /** Who is ingested, and a report on everybody asked for who is not. */
  private async select({
    playerIds,
    limit,
    minAgeHours,
  }: IngestionOptions): Promise<{
    selected: MappedPlayer[];
    reports: PlayerReport[];
  }> {
    const approved = await this.evidence.findApprovedPlayers(playerIds);
    const reports: PlayerReport[] = [];
    const newest = Date.now() - minAgeHours * 3_600_000;
    const due: MappedPlayer[] = [];

    for (const player of approved) {
      if (
        player.lastIngestedAt !== null &&
        player.lastIngestedAt.getTime() > newest
      ) {
        reports.push({
          playerId: player.playerId,
          name: player.name,
          providerPlayerId: player.providerPlayerId,
          outcome: 'skipped',
          reason: `ingested at ${player.lastIngestedAt.toISOString()}, less than ${minAgeHours} hours ago`,
        });
      } else {
        due.push(player);
      }
    }

    const known = new Set(approved.map(({ playerId }) => playerId));
    const unmapped = playerIds?.filter((playerId) => !known.has(playerId));

    if (unmapped && unmapped.length > 0) {
      const open = await this.mappings.list(
        'player',
        ['suggested', 'ambiguous'],
        unmapped,
      );

      for (const playerId of unmapped) {
        const candidates = open.filter((item) => item.canonicalId === playerId);
        const ambiguous = candidates.some(
          ({ status }) => status === 'ambiguous',
        );

        reports.push({
          playerId,
          name: candidates.at(0)?.canonicalName ?? null,
          providerPlayerId: null,
          outcome: ambiguous ? 'ambiguous' : 'skipped',
          reason: ambiguous
            ? 'the mapping is ambiguous and waits for review'
            : candidates.length > 0
              ? 'the suggested mapping is not approved'
              : 'there is no approved mapping',
        });
      }
    }

    for (const player of due.slice(limit)) {
      // Without a list, whoever is over the limit was never asked for.
      if (playerIds !== null) {
        reports.push({
          playerId: player.playerId,
          name: player.name,
          providerPlayerId: player.providerPlayerId,
          outcome: 'not_attempted',
          reason: `over the limit of ${limit} players`,
        });
      }
    }

    return { selected: due.slice(0, limit), reports };
  }

  /** The profile and the history are independent: one can fail alone. */
  private async ingestPlayer(
    player: MappedPlayer,
    allowance: RequestAllowance,
    log: RecordLog,
  ): Promise<ApiFootballError[]> {
    const { playerId, providerPlayerId } = player;
    const providerId = Number(providerPlayerId);
    const errors: ApiFootballError[] = [];
    const attempt = async (kind: RecordKind, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error: unknown) {
        // Anything else, such as a database failure, ends the run.
        if (!(error instanceof ApiFootballError)) {
          throw error;
        }

        errors.push(error);
        log.add(playerId, kind, 'failed', error.message);
      }
    };

    await attempt('date_of_birth', async () =>
      this.storeProfile(
        player,
        await this.client.getPlayerProfile(providerId, allowance),
        log,
      ),
    );

    if (!errors.some((error) => error.stopsRun)) {
      await attempt('transfer', async () =>
        this.storeTransfers(
          player,
          await this.client.getTransferHistory(providerId, allowance),
          log,
        ),
      );
    }

    if (errors.length === 0) {
      await this.evidence.markIngested(player, new Date());
    }

    return errors;
  }

  private async storeProfile(
    { playerId, providerPlayerId }: MappedPlayer,
    { endpoint, observedAt, data }: Observed<ApiFootballPlayerProfile | null>,
    log: RecordLog,
  ): Promise<void> {
    const from = { reference: referenceTo(endpoint), observedAt };

    if (data === null) {
      log.add(
        playerId,
        'date_of_birth',
        'skipped',
        'the provider has no profile under the mapped id',
      );
      return;
    }

    const dateOfBirth = realDate(data.birthDate);

    if (dateOfBirth === null) {
      log.add(
        playerId,
        'date_of_birth',
        'skipped',
        data.birthDate === null
          ? 'the provider gives no date of birth'
          : 'the date of birth given is not a real date',
      );
    } else if (!isPlausibleDateOfBirth(dateOfBirth, dayOf(observedAt))) {
      log.add(
        playerId,
        'date_of_birth',
        'skipped',
        `the date of birth given, ${dateOfBirth}, is implausible`,
      );
    } else {
      const { outcome, otherDates } = await this.evidence.saveDateOfBirth(
        providerPlayerId,
        dateOfBirth,
        from,
      );

      if (otherDates.length > 0) {
        log.add(
          playerId,
          'date_of_birth',
          'ambiguous',
          `the provider gives ${dateOfBirth} and gave ${otherDates.join(', ')} before; all are kept`,
        );
      } else {
        log.addStored(outcome);
      }
    }

    if (data.photoUrl !== null) {
      log.addStored(
        await this.evidence.saveImage(
          'player_photo',
          providerPlayerId,
          data.photoUrl,
          from,
        ),
      );
    }
  }

  private async storeTransfers(
    { playerId, providerPlayerId }: MappedPlayer,
    { endpoint, observedAt, data }: Observed<ApiFootballTransferHistory>,
    log: RecordLog,
  ): Promise<void> {
    const from = { reference: referenceTo(endpoint), observedAt };
    const result = await this.evidence.saveTransferHistory(
      providerPlayerId,
      transferEntries(data.transfers),
      from,
      data.updatedAt,
    );
    const clubs = data.transfers.flatMap((transfer) => [
      transfer.from,
      transfer.to,
    ]);
    const approvedClubs = await this.evidence.findApprovedClubs(
      clubs.flatMap(({ id }) => (id === null ? [] : [String(id)])),
    );

    for (const { entry, outcome } of result.entries) {
      const problem = usability(entry, dayOf(observedAt), approvedClubs);

      if (problem) {
        log.add(playerId, 'transfer', problem.outcome, problem.reason);
      } else {
        log.addStored(outcome);
      }
    }

    for (let count = 0; count < result.withdrawn; count += 1) {
      log.add(
        playerId,
        'transfer',
        'updated',
        'the provider no longer lists it; it is kept as withdrawn',
      );
    }

    if (result.keptDespiteEmptyListing > 0) {
      log.add(
        playerId,
        'transfer',
        'ambiguous',
        `the provider lists no transfers, but ${result.keptDespiteEmptyListing} are stored and were kept`,
      );
    } else if (result.entries.length === 0) {
      log.add(
        playerId,
        'transfer',
        'skipped',
        'the provider lists no transfers',
      );
    }

    const badges = new Map(
      clubs.flatMap(({ id, logoUrl }) =>
        logoUrl !== null && approvedClubs.has(String(id))
          ? [[String(id), logoUrl] as const]
          : [],
      ),
    );

    for (const [clubId, url] of badges) {
      log.addStored(
        await this.evidence.saveImage('club_badge', clubId, url, from),
      );
    }
  }
}

/** Why the analysis cannot use a stored transfer; null when it can. */
function usability(
  entry: TransferEntry,
  observedOn: string,
  approvedClubs: ReadonlySet<string>,
): { outcome: 'ambiguous' | 'skipped'; reason: string } | null {
  const {
    transferDate,
    fromProviderClubId: fromId,
    toProviderClubId: toId,
  } = entry;
  const to = entry.toProviderClubName ?? 'an unnamed club';

  if (transferDate === null) {
    return {
      outcome: 'ambiguous',
      reason: `the transfer to ${to} has no usable date`,
    };
  }

  if (transferDate > observedOn) {
    return {
      outcome: 'skipped',
      reason: `the transfer to ${to} on ${transferDate} is not completed yet`,
    };
  }

  if (toId === null) {
    return {
      outcome: 'ambiguous',
      reason: `the transfer on ${transferDate} has no identified destination`,
    };
  }

  if (fromId === toId) {
    return {
      outcome: 'skipped',
      reason: `the entry of ${transferDate} is from ${to} to itself`,
    };
  }

  return approvedClubs.has(toId)
    ? null
    : {
        outcome: 'ambiguous',
        reason: `the transfer on ${transferDate} is to ${to} (${toId}), which has no approved mapping`,
      };
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

class RecordLog {
  readonly counts: Record<RecordOutcome, number> = {
    imported: 0,
    updated: 0,
    skipped: 0,
    ambiguous: 0,
    failed: 0,
  };
  readonly issues: IngestionIssue[] = [];

  add(
    playerId: string,
    kind: RecordKind,
    outcome: RecordOutcome,
    reason: string,
  ): void {
    this.counts[outcome] += 1;
    this.issues.push({ playerId, kind, outcome, reason });
  }

  /** Unremarkable, so only counted. */
  addStored(outcome: StoredOutcome): void {
    this.counts[outcome === 'unchanged' ? 'skipped' : outcome] += 1;
  }
}
