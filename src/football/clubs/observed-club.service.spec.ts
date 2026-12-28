import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { FootballClubController } from './football-club.controller.js';
import {
  KNOWN_CLUB_IDS_SQL,
  OBSERVED_CLUBS_SQL,
  ObservedClubRepository,
} from './observed-club.repository.js';
import {
  InvalidObservedClubQueryError,
  ObservedClubService,
} from './observed-club.service.js';

describe('Observed clubs', () => {
  const query = vi.fn();
  let service: ObservedClubService;

  beforeEach(() => {
    vi.resetAllMocks();
    query.mockResolvedValue([
      { clubId: 'c_1', name: 'Alpha', imageUrl: null, extra: 'dropped' },
    ]);
    service = new ObservedClubService(
      new ObservedClubRepository({ query } as unknown as DataSource),
    );
  });

  it('reads clubs with bound league and season parameters', async () => {
    await expect(
      service.list({ leagueId: "l_1'; DROP TABLE x; --", season: '2026/2027' }),
    ).resolves.toEqual([{ clubId: 'c_1', name: 'Alpha', imageUrl: null }]);

    expect(query).toHaveBeenCalledWith(OBSERVED_CLUBS_SQL, [
      "l_1'; DROP TABLE x; --",
      '2026/2027',
    ]);
  });

  it('names the ids that are no known club', async () => {
    query.mockResolvedValue([{ clubId: 'c_1' }]);

    await expect(service.unknownIds(['c_1', 'c_9', "x'; --"])).resolves.toEqual(
      ['c_9', "x'; --"],
    );
    expect(query.mock.calls[0][0]).toBe(KNOWN_CLUB_IDS_SQL);
  });

  it('asks the database about no ids at all', async () => {
    await expect(service.unknownIds([])).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('selects home and away clubs of the league and season only', () => {
    expect(OBSERVED_CLUBS_SQL).toContain('home_club_id');
    expect(OBSERVED_CLUBS_SQL).toContain('away_club_id');
    expect(OBSERVED_CLUBS_SQL).toContain('UNION');
    expect(
      OBSERVED_CLUBS_SQL.match(/WHERE league_id = \$1 AND season = \$2/g),
    ).toHaveLength(2);
  });

  it.each([
    [{ season: '2026/2027' }],
    [{ leagueId: 'l_1' }],
    [{ leagueId: '', season: '2026/2027' }],
    [{ leagueId: ['l_1', 'l_2'], season: '2026/2027' }],
    [{ leagueId: 'l_1', season: 'x'.repeat(101) }],
  ])('rejects %j before querying', async (input) => {
    await expect(service.list(input)).rejects.toBeInstanceOf(
      InvalidObservedClubQueryError,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('answers an invalid query with 400', async () => {
    const controller = new FootballClubController(service);

    await expect(
      controller.list(undefined, '2026/2027'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
