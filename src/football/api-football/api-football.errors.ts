/*
 * Failures of API-Football requests. Messages name the request path and never
 * the API key, which is only ever sent as a header.
 */

export abstract class ApiFootballError extends Error {
  /**
   * Whether every further request would fail in the same way, so that a run
   * has to stop instead of spending its budget.
   */
  abstract readonly stopsRun: boolean;
}

export class ApiFootballNotConfiguredError extends ApiFootballError {
  readonly stopsRun = true;

  constructor() {
    super('API_FOOTBALL_API_KEY is not set, so API-Football cannot be used');
    this.name = 'ApiFootballNotConfiguredError';
  }
}

/** Our own limit, daily or for one run. The request was not sent. */
export class ApiFootballBudgetExceededError extends ApiFootballError {
  readonly stopsRun = true;

  constructor(readonly budget: string) {
    super(`API-Football request budget used up: ${budget}`);
    this.name = 'ApiFootballBudgetExceededError';
  }
}

/** The provider refused because of its own daily or per-minute limit. */
export class ApiFootballRateLimitError extends ApiFootballError {
  readonly stopsRun = true;

  constructor(
    readonly endpoint: string,
    readonly limit: 'daily' | 'per_minute',
  ) {
    super(
      `API-Football refused ${endpoint}: its ${limit === 'daily' ? 'daily' : 'per-minute'} limit is reached`,
    );
    this.name = 'ApiFootballRateLimitError';
  }
}

export class ApiFootballAuthenticationError extends ApiFootballError {
  readonly stopsRun = true;

  constructor(readonly endpoint: string) {
    super(`API-Football refused the API key for ${endpoint}`);
    this.name = 'ApiFootballAuthenticationError';
  }
}

/** A failed request: an HTTP status, a timeout or a network failure. */
export class ApiFootballRequestError extends ApiFootballError {
  readonly stopsRun = false;

  constructor(
    readonly endpoint: string,
    readonly reason: string,
  ) {
    super(`API-Football request failed for ${endpoint}: ${reason}`);
    this.name = 'ApiFootballRequestError';
  }
}

/** A response of an unexpected shape. Received values are not quoted. */
export class ApiFootballValidationError extends ApiFootballError {
  readonly stopsRun = false;

  constructor(
    readonly endpoint: string,
    readonly field: string,
    readonly expected: string,
  ) {
    super(
      `API-Football response validation failed for ${endpoint}: ${field} must be ${expected}`,
    );
    this.name = 'ApiFootballValidationError';
  }
}
