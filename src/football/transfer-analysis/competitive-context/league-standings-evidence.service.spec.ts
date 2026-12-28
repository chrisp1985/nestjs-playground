import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClubCompetitiveContextService } from '../../league-results/club-competitive-context.service.js';
import type { LeagueResultsReadRepository } from '../../league-results/league-results-read.repository.js';
import {
  SEASON,
  storedLeague,
} from '../../../../test/support/competitive-context.fixtures.js';
import { LeagueStandingsEvidenceService } from './league-standings-evidence.service.js';

function setup() {
  const findLeagueResults = vi.fn<
    LeagueResultsReadRepository['findLeagueResults']
  >(async (leagueId) => {
    if (leagueId === 'l_broken') {
      throw new Error('connection refused');
    }

    return leagueId === 'l_unknown'
      ? null
      : storedLeague(leagueId, { a: 'WWWWW' });
  });

  return {
    findLeagueResults,
    service: new LeagueStandingsEvidenceService(
      new ClubCompetitiveContextService({
        findLeagueResults,
      } as unknown as LeagueResultsReadRepository),
    ),
  };
}

describe('LeagueStandingsEvidenceService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads each league once, in the given season', async () => {
    const { service, findLeagueResults } = setup();
    const evidence = await service.gather(SEASON, ['l_1', 'l_2', 'l_1']);

    expect(findLeagueResults.mock.calls).toEqual([
      ['l_1', SEASON],
      ['l_2', SEASON],
    ]);
    expect(evidence.get('l_1')).toMatchObject({
      status: 'found',
      standings: { league: { leagueId: 'l_1' } },
    });
  });

  it('keeps nothing between runs', async () => {
    const { service, findLeagueResults } = setup();

    await service.gather(SEASON, ['l_1']);
    await service.gather(SEASON, ['l_1']);

    expect(findLeagueResults).toHaveBeenCalledTimes(2);
  });

  it('tells a failed read from missing results, without losing the others', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
    const { service } = setup();
    const evidence = await service.gather(SEASON, [
      'l_broken',
      'l_unknown',
      'l_1',
    ]);

    expect([...evidence].map(([id, { status }]) => [id, status])).toEqual([
      ['l_broken', 'failed'],
      ['l_unknown', 'not_stored'],
      ['l_1', 'found'],
    ]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('queries nothing without leagues', async () => {
    const { service, findLeagueResults } = setup();

    expect((await service.gather(SEASON, [])).size).toBe(0);
    expect(findLeagueResults).not.toHaveBeenCalled();
  });
});
