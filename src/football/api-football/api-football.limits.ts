export const DEFAULT_API_FOOTBALL_DAILY_REQUEST_LIMIT = 100;

/** Highest daily limit that can be configured, for as long as this is a pilot. */
export const MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT = 100;

export const DEFAULT_API_FOOTBALL_BASE_URL =
  'https://v3.football.api-sports.io';
export const DEFAULT_API_FOOTBALL_TIMEOUT_MS = 10_000;

/** Below ten requests a minute, the tightest per-minute limit expected. */
export const DEFAULT_API_FOOTBALL_MIN_INTERVAL_MS = 6_500;
