import { RequestAllowance } from '../api-football-request-budget.js';
import { runCommand, withApiFootball } from '../api-football-cli.js';
import { INGESTION_USAGE, parseIngestionArgs } from '../api-football.args.js';
import { ApiFootballClient } from '../api-football.client.js';
import { ApiFootballNotConfiguredError } from '../api-football.errors.js';
import { ApiFootballIngestionService } from './api-football-ingestion.service.js';

/*
 *   node dist/football/api-football/ingestion/api-football-ingestion.cli.js --help
 *
 * Exit code 0 when every selected player was ingested, 1 otherwise.
 */

async function main(): Promise<void> {
  const args = parseIngestionArgs(process.argv.slice(2));

  if (args === null) {
    console.log(INGESTION_USAGE);
    return;
  }

  await withApiFootball(async (get) => {
    if (!args.dryRun && !get(ApiFootballClient).isConfigured) {
      throw new ApiFootballNotConfiguredError();
    }

    const summary = await get(ApiFootballIngestionService).ingest({
      ...args,
      allowance: new RequestAllowance(args.maxRequests),
    });

    console.log(JSON.stringify(summary, null, 2));

    if (
      summary.stoppedEarly !== null ||
      summary.players.some(({ outcome }) => outcome === 'failed')
    ) {
      process.exitCode = 1;
    }
  });
}

runCommand(main, INGESTION_USAGE);
