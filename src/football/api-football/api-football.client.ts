import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiFootballRequestBudget,
  type RequestAllowance,
} from './api-football-request-budget.js';
import {
  ApiFootballAuthenticationError,
  ApiFootballBudgetExceededError,
  ApiFootballError,
  ApiFootballNotConfiguredError,
  ApiFootballRateLimitError,
  ApiFootballRequestError,
  ApiFootballValidationError,
} from './api-football.errors.js';
import {
  DEFAULT_API_FOOTBALL_BASE_URL,
  DEFAULT_API_FOOTBALL_MIN_INTERVAL_MS,
  DEFAULT_API_FOOTBALL_TIMEOUT_MS,
} from './api-football.limits.js';
import {
  groupTeamPlayers,
  groupTeamTransfers,
} from './api-football.grouping.js';
import type {
  ApiFootballPlayerProfile,
  ApiFootballSquadPlayer,
  ApiFootballTeam,
  ApiFootballTeamPlayer,
  ApiFootballTeamPlayerPages,
  ApiFootballTeamTransfers,
  ApiFootballTransferHistory,
  Observed,
} from './api-football.types.js';
import {
  parseEnvelope,
  parsePlayerProfiles,
  parseSquad,
  parseTeamPlayers,
  parseTeams,
  parseTeamTransfers,
  parseTransferHistory,
  type ApiFootballEnvelope,
} from './api-football.validation.js';

export const API_FOOTBALL_CLIENT_LIMITS = {
  /** Attempts at one request, the first included. */
  maxAttempts: 3,
  /** Pages read of one listing. */
  maxPages: 5,
  retryDelayMs: 2_000,
  /** The per-minute limit has passed after this. */
  rateLimitDelayMs: 60_000,
} as const;

/** What one attempt came to. Only a failure worth repeating is a retry. */
type Attempt =
  | { outcome: 'answered'; envelope: ApiFootballEnvelope }
  | { outcome: 'retry'; error: Error; delayMs: number };

/**
 * API-Football v3, for the ingestion and mapping commands only. Every attempt
 * is counted against the daily budget and the allowance of the run before it
 * is sent. The key is optional: without one, only using the client fails.
 */
@Injectable()
export class ApiFootballClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private nextRequestAt = 0;

  constructor(
    @Inject(ConfigService)
    config: ConfigService,
    @Inject(ApiFootballRequestBudget)
    private readonly budget: Pick<ApiFootballRequestBudget, 'reserve'>,
  ) {
    this.baseUrl = (
      config.get<string>('API_FOOTBALL_BASE_URL')?.trim() ||
      DEFAULT_API_FOOTBALL_BASE_URL
    ).replace(/\/+$/, '');
    this.apiKey = config.get<string>('API_FOOTBALL_API_KEY')?.trim() || null;
    this.timeoutMs = Number(
      config.get<unknown>('API_FOOTBALL_TIMEOUT_MS') ??
        DEFAULT_API_FOOTBALL_TIMEOUT_MS,
    );
    this.minIntervalMs = Number(
      config.get<unknown>('API_FOOTBALL_MIN_INTERVAL_MS') ??
        DEFAULT_API_FOOTBALL_MIN_INTERVAL_MS,
    );
  }

  get isConfigured(): boolean {
    return this.apiKey !== null;
  }

  /** Null when the provider does not know the player. */
  async getPlayerProfile(
    playerId: number,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballPlayerProfile | null>> {
    const found = await this.list(
      '/players/profiles',
      { player: String(playerId) },
      allowance,
      parsePlayerProfiles,
    );

    return { ...found, data: only(found, (player) => player.id === playerId) };
  }

  /** By last name, as the provider searches it; it takes 3 characters. */
  async searchPlayerProfiles(
    lastName: string,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballPlayerProfile[]>> {
    return this.list(
      '/players/profiles',
      { search: lastName },
      allowance,
      parsePlayerProfiles,
    );
  }

  /** By name; the provider takes at least 3 characters. */
  async searchTeams(
    name: string,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballTeam[]>> {
    return this.list('/teams', { search: name }, allowance, parseTeams);
  }

  async getSquad(
    teamId: number,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballSquadPlayer[]>> {
    return this.list(
      '/players/squads',
      { team: String(teamId) },
      allowance,
      (response, endpoint) => parseSquad(response, endpoint, teamId),
    );
  }

  async getTransferHistory(
    playerId: number,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballTransferHistory>> {
    const endpoint = pathOf('/transfers', { player: String(playerId) });
    // All pages first: a history that is cut short would look complete.
    const { data, observedAt } = await this.list(
      '/transfers',
      { player: String(playerId) },
      allowance,
      (response) => response,
    );

    return {
      endpoint,
      observedAt,
      data: parseTransferHistory(data, endpoint, playerId),
    };
  }

  /**
   * The players of a team in a season, each once. The season is the year it
   * starts in. Cut short by the budget or a failure, it gives nothing.
   */
  async getTeamPlayers(
    teamId: number,
    season: number,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballTeamPlayer[]>> {
    const found = await this.list(
      '/players',
      { team: String(teamId), season: String(season) },
      allowance,
      (response, endpoint) =>
        parseTeamPlayers(response, { endpoint, observedAt: new Date() }),
    );

    return { ...found, data: groupTeamPlayers(found.data) };
  }

  /**
   * The same listing for diagnostics: keeps what was read when the allowance
   * or a failure cuts it short, and says so. Never a source of evidence.
   */
  async inspectTeamPlayers(
    teamId: number,
    season: number,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballTeamPlayerPages>> {
    const endpoint = teamPlayersPage(teamId, season, 1);
    const pages: ApiFootballTeamPlayerPages['pages'] = [];
    const entries: ApiFootballTeamPlayer[] = [];
    let failure: string | null = null;
    let totalPages = 1;

    try {
      for (let page = 1; page <= totalPages; page += 1) {
        const request = teamPlayersPage(teamId, season, page);
        const envelope = await this.request(request, allowance);

        pages.push({
          endpoint: request,
          currentPage: envelope.currentPage,
          totalPages: envelope.reportedPages,
          reportedResults: envelope.reportedResults,
          entries: envelope.response.length,
        });
        assertRequestedPage(envelope, page, request);
        totalPages = envelope.totalPages;
        entries.push(
          ...parseTeamPlayers(envelope.response, {
            endpoint: request,
            observedAt: new Date(),
          }),
        );
      }
    } catch (error: unknown) {
      if (!(error instanceof ApiFootballError)) {
        throw error;
      }

      failure = error.message;
    }

    return {
      endpoint,
      observedAt: new Date(),
      data: {
        pages,
        allPagesRead:
          failure !== null ? false : agreeOnPageCount(pages) ? true : null,
        players: groupTeamPlayers(entries),
        failure,
      },
    };
  }

  /**
   * The transfers listed for a team, by player. Not known to be the whole
   * career of any of them: that takes getTransferHistory.
   */
  async getTeamTransfers(
    teamId: number,
    allowance: RequestAllowance,
  ): Promise<Observed<ApiFootballTeamTransfers>> {
    const found = await this.list(
      '/transfers',
      { team: String(teamId) },
      allowance,
      (response, endpoint) =>
        parseTeamTransfers(response, { endpoint, observedAt: new Date() }),
    );

    return {
      ...found,
      data: {
        teamId,
        coverage: 'team_listing_not_verified_as_career_history',
        players: groupTeamTransfers(found.data),
      },
    };
  }

  /**
   * Every page of a listing. An error when there are too many, or when the
   * page count changes on the way: a page may then be missing, and what is
   * missing from a transfer history is stored as withdrawn.
   */
  private async list<T>(
    path: string,
    params: Record<string, string>,
    allowance: RequestAllowance,
    parse: (response: unknown[], endpoint: string) => T[],
  ): Promise<Observed<T[]>> {
    const endpoint = pathOf(path, params);
    const items: T[] = [];
    let totalPages = 1;
    let firstCount: number | null = null;

    for (let page = 1; page <= totalPages; page += 1) {
      // Not every endpoint takes a page, so the first one is left implicit.
      const request =
        page === 1 ? endpoint : pathOf(path, { ...params, page: `${page}` });
      const envelope = await this.request(request, allowance);

      assertRequestedPage(envelope, page, request);

      if (page === 1) {
        ({ totalPages, reportedPages: firstCount } = envelope);
      } else if (envelope.reportedPages !== firstCount) {
        throw new ApiFootballValidationError(
          request,
          'paging.total',
          'the same on every page',
        );
      }

      if (totalPages > API_FOOTBALL_CLIENT_LIMITS.maxPages) {
        throw new ApiFootballRequestError(
          endpoint,
          `${totalPages} pages are more than the ${API_FOOTBALL_CLIENT_LIMITS.maxPages} read; narrow the request`,
        );
      }

      items.push(...parse(envelope.response, request));
    }

    return { endpoint, observedAt: new Date(), data: items };
  }

  private async request(
    endpoint: string,
    allowance: RequestAllowance,
  ): Promise<ApiFootballEnvelope> {
    const { apiKey } = this;

    if (apiKey === null) {
      throw new ApiFootballNotConfiguredError();
    }

    for (let attempt = 1; ; attempt += 1) {
      allowance.assertAvailable();
      await this.waitForTurn();
      await this.budget.reserve(endpoint);
      allowance.spend();

      const result = await this.attempt(endpoint, apiKey);

      if (result.outcome === 'answered') {
        return result.envelope;
      }

      if (attempt >= API_FOOTBALL_CLIENT_LIMITS.maxAttempts) {
        throw result.error;
      }

      // Says why the last request failed, and does not wait for nothing.
      if (allowance.remaining < 1) {
        throw new ApiFootballBudgetExceededError(
          `${allowance.limit} requests in this run; the last one failed: ${result.error.message}`,
        );
      }

      await this.wait(result.delayMs * attempt);
    }
  }

  private async attempt(endpoint: string, apiKey: string): Promise<Attempt> {
    const retry = (reason: string): Attempt => ({
      outcome: 'retry',
      error: new ApiFootballRequestError(endpoint, reason),
      delayMs: API_FOOTBALL_CLIENT_LIMITS.retryDelayMs,
    });
    const rateLimited: Attempt = {
      outcome: 'retry',
      error: new ApiFootballRateLimitError(endpoint, 'per_minute'),
      delayMs: API_FOOTBALL_CLIENT_LIMITS.rateLimitDelayMs,
    };
    let body: unknown;

    try {
      const response = await fetch(`${this.baseUrl}${endpoint}`, {
        headers: { 'x-apisports-key': apiKey, Accept: 'application/json' },
        // A redirect could carry the key to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (response.status === 401 || response.status === 403) {
        throw new ApiFootballAuthenticationError(endpoint);
      }

      if (response.status === 429) {
        // The daily limit does not pass by waiting.
        if (response.headers.get('x-ratelimit-requests-remaining') === '0') {
          throw new ApiFootballRateLimitError(endpoint, 'daily');
        }

        return rateLimited;
      }

      // 499 is how the provider reports its own timeout.
      if (response.status === 499 || response.status >= 500) {
        return retry(`HTTP ${response.status}`);
      }

      if (response.status !== 200) {
        throw new ApiFootballRequestError(endpoint, `HTTP ${response.status}`);
      }

      body = await response.json();
    } catch (error: unknown) {
      if (
        error instanceof ApiFootballAuthenticationError ||
        error instanceof ApiFootballRateLimitError ||
        error instanceof ApiFootballRequestError
      ) {
        throw error;
      }

      if (error instanceof SyntaxError) {
        throw new ApiFootballValidationError(
          endpoint,
          'response body',
          'valid JSON',
        );
      }

      return retry(
        error instanceof Error && error.name === 'TimeoutError'
          ? `no answer within ${this.timeoutMs} ms`
          : 'network failure',
      );
    }

    const envelope = parseEnvelope(body, endpoint);
    const codes = Object.keys(envelope.errors);

    if (codes.includes('token')) {
      throw new ApiFootballAuthenticationError(endpoint);
    }

    if (codes.includes('requests')) {
      throw new ApiFootballRateLimitError(endpoint, 'daily');
    }

    if (codes.includes('rateLimit')) {
      return rateLimited;
    }

    if (codes.length > 0) {
      throw new ApiFootballRequestError(
        endpoint,
        `the provider reported an error about: ${codes.join(', ').slice(0, 200)}`,
      );
    }

    return { outcome: 'answered', envelope };
  }

  /** Spaces requests out, whichever method sends them. */
  private async waitForTurn(): Promise<void> {
    const now = Date.now();
    const turn = Math.max(now, this.nextRequestAt);

    this.nextRequestAt = turn + this.minIntervalMs;

    if (turn > now) {
      await this.wait(turn - now);
    }
  }

  /** Replaced in tests. */
  protected async wait(milliseconds: number): Promise<void> {
    await sleep(milliseconds);
  }
}

function pathOf(path: string, params: Record<string, string>): string {
  return `${path}?${new URLSearchParams(params)}`;
}

/** Path and query of one page of a team's players; the first is implicit. */
export function teamPlayersPage(
  teamId: number,
  season: number,
  page: number,
): string {
  return pathOf('/players', {
    team: String(teamId),
    season: String(season),
    ...(page > 1 && { page: String(page) }),
  });
}

/** Whether every page gave a page count, and the same one. */
function agreeOnPageCount(pages: ApiFootballTeamPlayerPages['pages']): boolean {
  return pages.every(
    ({ totalPages }) =>
      totalPages !== null && totalPages === pages[0].totalPages,
  );
}

/** Otherwise a page that is ignored would pass for the one asked for. */
function assertRequestedPage(
  { currentPage }: ApiFootballEnvelope,
  page: number,
  request: string,
): void {
  if (page > 1 && currentPage !== null && currentPage !== page) {
    throw new ApiFootballValidationError(
      request,
      'paging.current',
      'the requested page',
    );
  }
}

/** The entry asked for; any other in its place is a fault of the provider. */
function only<T>(
  { endpoint, data }: Observed<T[]>,
  isRequested: (item: T) => boolean,
): T | null {
  const found = data.find(isRequested);

  if (!found && data.length > 0) {
    throw new ApiFootballValidationError(
      endpoint,
      'response[0]',
      'the requested entry',
    );
  }

  return found ?? null;
}
