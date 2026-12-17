/**
 * How long a worker holds a claimed agent run. The lease is not renewed, so
 * a run, including writing its result, must finish within it; after that its
 * writes are refused and another worker may claim the run.
 */
export const AGENT_RUN_PROCESSING_LEASE_MS = 4 * 60 * 1000;
