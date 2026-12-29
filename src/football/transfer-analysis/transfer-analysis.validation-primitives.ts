import {
  boundedInteger,
  plainObject,
  SEARCH_LIMITS,
} from '../recruitment/transfer-candidate.validation.js';

/*
 * Bounds and field readers shared by the runtime validation of the transfer
 * analysis: its request and result, the LLM's draft, the feasibility
 * assessment and the recruitment evidence file. Each reader reports problems
 * to `issues` and returns null for an invalid value.
 */

export const TRANSFER_ANALYSIS_LIMITS = {
  minRecommendations: 1,
  maxRecommendations: 10,
  maxTextLength: 4_000,
  maxListEntries: 30,
  maxEvidenceItems: 20,
  maxStatistics: 40,
  maxBreakdownComponents: 12,
  maxObservedClubs: 10,
  /** Bound on any count, well beyond any real aggregate. */
  maxCount: 1_000_000,
  /** Bound on any metric value, as for candidate search filters. */
  maxAbsoluteValue: SEARCH_LIMITS.maxAbsoluteFilterValue,
  /**
   * Allowed difference between a score and the same score recomputed from
   * its breakdown or statistics: scores are rounded to one decimal.
   */
  scoreTolerance: 0.05,
  /** Allowed difference between a breakdown weight and its profile weight. */
  weightTolerance: 1e-9,
  /** Allowed rounding of a formation proportion. */
  proportionTolerance: 1e-3,
  /** Bound on a rejected value quoted in an issue, once escaped. */
  maxQuotedLength: 48,
} as const;

/**
 * A rejected value, for an issue that is logged, stored and shown. Strings are
 * quoted, with everything but printable ASCII escaped (so no line breaks,
 * terminal sequences or bidirectional overrides), and cut to
 * `maxQuotedLength`. Any other value is only named by its type.
 */
export function quoteRejected(value: unknown): string {
  if (typeof value !== 'string') {
    if (value === null) return 'null';

    return Array.isArray(value)
      ? 'an array'
      : `a value of type ${typeof value}`;
  }

  let quoted = '';

  // By UTF-16 unit, stopping at the bound however long the value is.
  for (let index = 0; index < value.length; index += 1) {
    const unit = value[index];
    const escaped = /[\x20-\x7e]/.test(unit)
      ? unit.replace(/["\\]/, '\\$&')
      : `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`;

    if (
      quoted.length + escaped.length >
      TRANSFER_ANALYSIS_LIMITS.maxQuotedLength
    ) {
      return `"${quoted}…"`;
    }

    quoted += escaped;
  }

  return `"${quoted}"`;
}

/** A plain object with exactly these fields: none missing, none extra. */
export function exactObject<K extends string>(
  value: unknown,
  field: string,
  fields: readonly K[],
  issues: string[],
): Record<K, unknown> | null {
  const record = plainObject(value, field, fields, issues);

  if (!record) {
    return null;
  }

  const missing = fields.filter((key) => !Object.hasOwn(record, key));

  if (missing.length > 0) {
    issues.push(`${field} is missing fields: ${missing.join(', ')}`);
    return null;
  }

  return record as Record<K, unknown>;
}

/** The required fields, and those of the optional ones the value has. */
export function withPresent<R extends string, O extends string>(
  value: unknown,
  required: readonly R[],
  optional: readonly O[],
): (R | O)[] {
  return [
    ...required,
    ...optional.filter(
      (key) =>
        typeof value === 'object' &&
        value !== null &&
        Object.hasOwn(value, key),
    ),
  ];
}

/**
 * An array of `min` to `max` items, each read by `item`. Null if the array
 * or any item is invalid; every problem is reported.
 */
export function list<T>(
  value: unknown,
  field: string,
  min: number,
  max: number,
  issues: string[],
  item: (value: unknown, field: string, issues: string[]) => T | null,
): T[] | null {
  if (!Array.isArray(value)) {
    issues.push(`${field} must be an array`);
    return null;
  }

  if (value.length < min || value.length > max) {
    issues.push(`${field} must contain from ${min} to ${max} entries`);
    return null;
  }

  const items = value.map((entry, index) =>
    item(entry, `${field}[${index}]`, issues),
  );

  return items.includes(null) ? null : (items as T[]);
}

export function text(
  value: unknown,
  field: string,
  issues: string[],
): string | null {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > TRANSFER_ANALYSIS_LIMITS.maxTextLength
  ) {
    issues.push(
      `${field} must be a non-empty string of at most ${TRANSFER_ANALYSIS_LIMITS.maxTextLength} characters`,
    );
    return null;
  }

  return value;
}

export function textList(
  value: unknown,
  field: string,
  min: number,
  issues: string[],
): string[] | null {
  return list(
    value,
    field,
    min,
    TRANSFER_ANALYSIS_LIMITS.maxListEntries,
    issues,
    text,
  );
}

export function count(
  value: unknown,
  field: string,
  issues: string[],
  min = 0,
): number | null {
  return boundedInteger(
    value,
    field,
    min,
    TRANSFER_ANALYSIS_LIMITS.maxCount,
    issues,
  );
}

export function countsOf<K extends string>(
  record: Record<K, unknown>,
  field: string,
  fields: readonly K[],
  issues: string[],
): Record<K, number> | null {
  const counts = {} as Record<K, number>;
  let valid = true;

  for (const key of fields) {
    const result = count(record[key], `${field}.${key}`, issues);

    if (result === null) {
      valid = false;
    } else {
      counts[key] = result;
    }
  }

  return valid ? counts : null;
}

export function boundedNumber(
  value: unknown,
  field: string,
  min: number,
  max: number,
  issues: string[],
): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    issues.push(`${field} must be a number from ${min} to ${max}`);
    return null;
  }

  return value;
}

/** A finite number or null; undefined when invalid. */
export function nullableNumber(
  value: unknown,
  field: string,
  issues: string[],
): number | null | undefined {
  if (value === null) {
    return null;
  }

  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Math.abs(value) > TRANSFER_ANALYSIS_LIMITS.maxAbsoluteValue
  ) {
    issues.push(
      `${field} must be a finite number or null (null means not reported)`,
    );
    return undefined;
  }

  return value;
}

/** A UTC calendar date, YYYY-MM-DD. */
export function isoDate(
  value: unknown,
  field: string,
  issues: string[],
): string | null {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  ) {
    issues.push(`${field} must be a date as YYYY-MM-DD`);
    return null;
  }

  return value;
}

export function unique(
  values: readonly string[],
  field: string,
  key: string,
  issues: string[],
): void {
  const duplicates = values.filter(
    (value, index) => values.indexOf(value) !== index,
  );

  if (duplicates.length > 0) {
    issues.push(
      `${field} has duplicate ${key}: ${[...new Set(duplicates)].join(', ')}`,
    );
  }
}
