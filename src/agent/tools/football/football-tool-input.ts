import { SEARCH_LIMITS } from '../../../football/recruitment/transfer-candidate.validation.js';
import { AgentToolError } from '../../types/agent-tool-error.js';

/*
 * Runtime validation of football tool arguments. Arguments come from the LLM
 * and are untrusted: the shape is checked, unknown fields are rejected and
 * identifiers are bounded with the same rules as the transfer candidate
 * search, before the football services apply their own validation.
 */

export const MAX_ID_LENGTH = SEARCH_LIMITS.maxIdLength;

/** The JSON schema of an identifier argument. */
export function idSchema(description: string) {
    return {
        type: 'string',
        minLength: 1,
        maxLength: MAX_ID_LENGTH,
        description,
    } as const;
}

export const SEASON_DESCRIPTION =
    'Season label exactly as ingested, e.g. "2026/2027".';

/**
 * Checks that the input is a plain object with only the allowed fields, then
 * reads required and optional identifiers from it. Collects every problem
 * and throws one AgentToolError listing them all.
 */
export function readIdArguments<
    Required extends string,
    Optional extends string,
>(
    input: unknown,
    required: readonly Required[],
    optional: readonly Optional[],
): Record<Required, string> & Record<Optional, string | null> {
    if (
        typeof input !== 'object' ||
        input === null ||
        Array.isArray(input) ||
        (Object.getPrototypeOf(input) !== Object.prototype &&
            Object.getPrototypeOf(input) !== null)
    ) {
        throw new AgentToolError(
            'invalid_input',
            'arguments must be a JSON object',
        );
    }

    const record = input as Record<string, unknown>;
    const allowed: readonly string[] = [...required, ...optional];
    const issues: string[] = [];
    const unsupported = Object.keys(record).filter(
        (key) => !allowed.includes(key),
    );

    if (unsupported.length > 0) {
        issues.push(
            `unsupported arguments: ${unsupported.map(describeKey).join(', ')}; allowed: ${allowed.join(', ')}`,
        );
    }

    const result: Record<string, string | null> = {};

    for (const field of required) {
        result[field] = readId(record[field], field, issues);
    }

    for (const field of optional) {
        const value = record[field];

        result[field] =
            value === undefined || value === null
                ? null
                : readId(value, field, issues);
    }

    if (issues.length > 0) {
        throw new AgentToolError('invalid_input', issues.join('; '));
    }

    return result as Record<Required, string> &
        Record<Optional, string | null>;
}

function readId(
    value: unknown,
    field: string,
    issues: string[],
): string | null {
    if (
        typeof value !== 'string' ||
        value.trim().length === 0 ||
        value.length > MAX_ID_LENGTH ||
        // Control characters are never part of an identifier.
        // oxlint-disable-next-line no-control-regex
        /[\u0000-\u001f\u007f]/.test(value)
    ) {
        issues.push(
            `${field} must be a non-empty string of at most ${MAX_ID_LENGTH} printable characters`,
        );
        return null;
    }

    return value;
}

/** Unexpected keys are echoed back bounded, so a huge key cannot bloat the error. */
function describeKey(key: string): string {
    return JSON.stringify(key.length > 40 ? `${key.slice(0, 40)}…` : key);
}

/** For messages that repeat an identifier the LLM supplied. */
export function quoteId(id: string): string {
    return JSON.stringify(id);
}
