import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ApiFootballBudgetExceededError } from './api-football.errors.js';
import {
  DEFAULT_API_FOOTBALL_DAILY_REQUEST_LIMIT,
  MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT,
} from './api-football.limits.js';
import { API_FOOTBALL_PROVIDER } from './api-football.types.js';

/**
 * Limits the requests sent in any 24 hours. Counted in the database before
 * each attempt is sent, so that retries, repeated commands and concurrent
 * processes all share one budget, and a crash cannot lose count.
 *
 * A sliding window rather than a calendar day, because when the provider
 * resets its own quota is not known: at most the limit is then sent in a day
 * of any time zone.
 */
@Injectable()
export class ApiFootballRequestBudget {
  readonly dailyLimit: number;

  constructor(
    @Inject(DataSource)
    private readonly dataSource: DataSource,
    @Inject(ConfigService)
    config: ConfigService,
  ) {
    const limit = Number(
      config.get<unknown>('API_FOOTBALL_DAILY_REQUEST_LIMIT') ??
        DEFAULT_API_FOOTBALL_DAILY_REQUEST_LIMIT,
    );

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT
    ) {
      throw new Error(
        `API_FOOTBALL_DAILY_REQUEST_LIMIT must be a whole number from 1 to ${MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT}`,
      );
    }

    this.dailyLimit = limit;
  }

  /** Records one request that is about to be sent, or throws. */
  async reserve(endpoint: string): Promise<void> {
    const reserved = await this.dataSource.transaction(async (manager) => {
      // Counting and recording have to be one step for concurrent processes.
      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`football_provider_requests:${API_FOOTBALL_PROVIDER}`],
      );

      // clock_timestamp(), as NOW() predates any wait for the lock.
      const rows: unknown[] = await manager.query(
        `INSERT INTO football_provider_requests (provider, endpoint, requested_at)
        SELECT $1, $2, clock_timestamp()
        WHERE (
          SELECT COUNT(*)
          FROM football_provider_requests
          WHERE provider = $1
            AND requested_at > clock_timestamp() - INTERVAL '24 hours'
        ) < $3
        RETURNING request_id`,
        [API_FOOTBALL_PROVIDER, endpoint, this.dailyLimit],
      );

      return rows.length === 1;
    });

    if (!reserved) {
      throw new ApiFootballBudgetExceededError(
        `${this.dailyLimit} requests in 24 hours`,
      );
    }
  }

  /** Requests that may still be sent now. */
  async remaining(): Promise<number> {
    const [{ used }]: { used: number }[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS used
      FROM football_provider_requests
      WHERE provider = $1
        AND requested_at > clock_timestamp() - INTERVAL '24 hours'`,
      [API_FOOTBALL_PROVIDER],
    );

    return Math.max(0, this.dailyLimit - used);
  }
}

/** The requests one command may send, retries included. */
export class RequestAllowance {
  private spent = 0;

  constructor(readonly limit: number) {}

  get used(): number {
    return this.spent;
  }

  get remaining(): number {
    return this.limit - this.spent;
  }

  assertAvailable(): void {
    if (this.remaining < 1) {
      throw new ApiFootballBudgetExceededError(
        `${this.limit} requests in this run`,
      );
    }
  }

  spend(): void {
    this.spent += 1;
  }
}
