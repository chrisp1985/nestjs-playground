import { RequestAllowance } from '../api-football-request-budget.js';
import { runCommand, withApiFootball } from '../api-football-cli.js';
import {
  MAPPING_USAGE,
  parseMappingArgs,
  type MappingArgs,
} from '../api-football.args.js';
import { ApiFootballClient } from '../api-football.client.js';
import { ApiFootballNotConfiguredError } from '../api-football.errors.js';
import { IdentityMappingRepository } from './identity-mapping.repository.js';
import {
  IdentitySuggestionService,
  type SuggestionReport,
} from './identity-suggestion.service.js';

/*
 *   node dist/football/api-football/identity/identity-mapping.cli.js --help
 *
 * Exit code 0 when the command was carried out, 1 otherwise. Ambiguous and
 * unresolved identities are results, not failures.
 */

async function main(): Promise<void> {
  const args = parseMappingArgs(process.argv.slice(2));

  if (args === null) {
    console.log(MAPPING_USAGE);
    return;
  }

  await withApiFootball(async (get) => {
    if (
      args.command === 'suggest-clubs' ||
      args.command === 'suggest-players'
    ) {
      if (!args.dryRun && !get(ApiFootballClient).isConfigured) {
        throw new ApiFootballNotConfiguredError();
      }

      const report = await suggest(get(IdentitySuggestionService), args);

      console.log(JSON.stringify(report, null, 2));

      if (report.stoppedEarly !== null || report.failed.length > 0) {
        process.exitCode = 1;
      }

      return;
    }

    const mappings = get(IdentityMappingRepository);
    const result =
      args.command === 'list'
        ? await mappings.list(args.entity, args.statuses)
        : await mappings[args.command](args);

    console.log(JSON.stringify(result, null, 2));
  });
}

function suggest(
  service: IdentitySuggestionService,
  args: Extract<MappingArgs, { maxRequests: number }>,
): Promise<SuggestionReport> {
  const allowance = new RequestAllowance(args.maxRequests);

  return args.command === 'suggest-clubs'
    ? service.suggestClubs({ ...args, allowance })
    : service.suggestPlayers({ ...args, allowance });
}

runCommand(main, MAPPING_USAGE);
