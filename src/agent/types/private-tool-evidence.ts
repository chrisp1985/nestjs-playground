/**
 * Application-side evidence a tool retains next to its LLM-facing result,
 * e.g. the original service result before compact formatting.
 *
 * It must never reach the LLM, an agent event, a client response or a log.
 * The orchestration service only ever sends a tool's `result`; this wrapper
 * guards every other path, in case an object holding it is passed on whole:
 *
 * - JSON.stringify omits it (toJSON returns undefined);
 * - console and logger output shows an empty object, because the value is in
 *   a # field;
 * - structuredClone and object spread do not copy the value.
 *
 * Application code reads it deliberately, through `value`.
 */
export class PrivateToolEvidence<Value = unknown> {
    readonly #value: Value;

    constructor(value: Value) {
        this.#value = value;
    }

    get value(): Value {
        return this.#value;
    }

    toJSON(): undefined {
        return undefined;
    }
}
