/**
 * - invalid_input: the tool arguments failed validation.
 * - not_found: a requested entity does not exist in the data source.
 * - not_permitted: the tool is not available to the current workflow.
 */
export type AgentToolErrorCode =
    | 'invalid_input'
    | 'not_found'
    | 'not_permitted';

/**
 * A tool failure whose message is safe to show to the LLM and in the run
 * timeline. Tools throw it only with messages they composed themselves from
 * validated input: never with database, provider or stack trace details.
 *
 * Every other error a tool throws is treated as an internal failure and
 * reported to the LLM only as a generic message.
 */
export class AgentToolError extends Error {
    constructor(
        readonly code: AgentToolErrorCode,
        message: string,
    ) {
        super(message);
        this.name = 'AgentToolError';
    }
}

export const GENERIC_TOOL_FAILURE = 'Tool execution failed';

/** The message the LLM and the timeline see for a failed tool call. */
export function toolFailureMessage(error: unknown): string {
    return error instanceof AgentToolError
        ? `${error.code}: ${error.message}`
        : GENERIC_TOOL_FAILURE;
}
