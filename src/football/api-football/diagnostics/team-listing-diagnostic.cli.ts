import { RequestAllowance } from '../api-football-request-budget.js';
import { runCommand, withApiFootball } from '../api-football-cli.js';
import { DIAGNOSTIC_USAGE, parseDiagnosticArgs } from '../api-football.args.js';
import { ApiFootballClient } from '../api-football.client.js';
import { ApiFootballNotConfiguredError } from '../api-football.errors.js';
import { TeamListingDiagnosticService } from './team-listing-diagnostic.service.js';

/*
 *   node dist/football/api-football/diagnostics/team-listing-diagnostic.cli.js --help
 *
 * Exit code 0 when everything asked for was read, 1 otherwise.
 */

async function main(): Promise<void> {
  const args = parseDiagnosticArgs(process.argv.slice(2));

  if (args === null) {
    console.log(DIAGNOSTIC_USAGE);
    return;
  }

  await withApiFootball(async (get) => {
    if (!args.dryRun && !get(ApiFootballClient).isConfigured) {
      throw new ApiFootballNotConfiguredError();
    }

    const diagnostic = get(TeamListingDiagnosticService);
    const allowance = new RequestAllowance(args.maxRequests);
    const report =
      args.mode === 'squad'
        ? await diagnostic.inspectSquad({ ...args, allowance })
        : args.mode === 'profiles'
          ? await diagnostic.inspectProfiles({ ...args, allowance })
          : await diagnostic.inspect({ ...args, allowance });

    console.log(JSON.stringify(report, null, 2));

    if (report.failures.length > 0) {
      process.exitCode = 1;
    }
  });
}

runCommand(main, DIAGNOSTIC_USAGE);
