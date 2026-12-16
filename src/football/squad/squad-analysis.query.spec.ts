import { describe, expect, it } from 'vitest';
import { APPEARANCE_PREDICATE } from '../statistics/player-aggregation.query.js';
import {
  buildClubMatchesQuery,
  buildSquadMembersQuery,
  buildStartingSlotsQuery,
  decodeClubMatchRow,
  decodeSquadMemberRow,
  decodeStartingSlotRow,
  type SquadAnalysisSqlScope,
} from './squad-analysis.query.js';

// SQL behaviour against real data is covered by
// test/squad-analysis.e2e-spec.ts; these tests cover the generated text,
// parameter binding and row decoding.
describe('squad analysis queries', () => {
  const scope: SquadAnalysisSqlScope = {
    clubId: 'c_1',
    season: '2026/2027',
    leagueId: null,
  };
  const builders = [
    buildClubMatchesQuery,
    buildSquadMembersQuery,
    buildStartingSlotsQuery,
  ].map((build) => [build.name, build] as const);

  it.each(builders)(
    '%s binds club and season, and league only when set',
    (_name, build) => {
      const query = build(scope);

      expect(query.parameters).toEqual(['c_1', '2026/2027']);
      expect(query.sql).toContain('m.season = $2::text');
      expect(query.sql).toContain(
        '(m.home_club_id = $1::text OR m.away_club_id = $1::text)',
      );
      expect(query.sql).not.toContain('league_id = ');

      const scoped = build({ ...scope, leagueId: 'l_1' });

      expect(scoped.parameters).toEqual(['c_1', '2026/2027', 'l_1']);
      expect(scoped.sql).toContain('m.league_id = $3::text');
    },
  );

  it.each(builders)(
    '%s never splices caller values into the SQL',
    (_name, build) => {
      const hostile = "x'; DROP TABLE football_matches; --";
      const query = build({
        clubId: hostile,
        season: hostile,
        leagueId: hostile,
      });

      expect(query.sql).not.toContain(hostile);
      expect(query.parameters).toEqual([hostile, hostile, hostile]);
    },
  );

  it('restricts player rows to the club', () => {
    expect(buildSquadMembersQuery(scope).sql).toContain(
      'WHERE s.club_id = $1::text',
    );
    expect(buildSquadMembersQuery(scope).sql).toContain(
      'WHERE l.club_id = $1::text',
    );
    expect(buildStartingSlotsQuery(scope).sql).toContain(
      'WHERE l.club_id = $1::text',
    );
  });

  it('defines appearances exactly as the shared player aggregation does', () => {
    expect(buildSquadMembersQuery(scope).sql).toContain(
      `(s.player_id IS NOT NULL AND ${APPEARANCE_PREDICATE}) AS appeared`,
    );
  });

  it('selects only starters for starting slots', () => {
    expect(buildStartingSlotsQuery(scope).sql).toContain(
      'l.is_starter IS TRUE',
    );
  });

  describe('decoding', () => {
    it('decodes a club match row', () => {
      expect(
        decodeClubMatchRow({
          matchId: 'm_1',
          leagueId: 'l_1',
          kickoffAt: new Date('2026-08-20T19:00:00Z'),
          hasTeamStatistics: true,
          formation: null,
          hasLineups: false,
          hasPlayerStatistics: true,
        }),
      ).toEqual({
        matchId: 'm_1',
        leagueId: 'l_1',
        kickoffAt: new Date('2026-08-20T19:00:00Z'),
        hasTeamStatistics: true,
        formation: null,
        hasLineups: false,
        hasPlayerStatistics: true,
      });
    });

    it('decodes a squad member row, keeping a missing appearance date null', () => {
      expect(
        decodeSquadMemberRow({
          playerId: 'p_1',
          name: 'Synthetic Player',
          imageUrl: null,
          matchdaySquads: '3',
          withoutAppearance: 3,
          withoutLineupEntry: 0,
          withoutPlayerStatistics: 1,
          mostRecentNamedAt: '2026-09-01T15:00:00Z',
          mostRecentAppearanceAt: null,
        }),
      ).toEqual({
        playerId: 'p_1',
        name: 'Synthetic Player',
        imageUrl: null,
        matchdaySquads: 3,
        withoutAppearance: 3,
        withoutLineupEntry: 0,
        withoutPlayerStatistics: 1,
        mostRecentNamedAt: new Date('2026-09-01T15:00:00Z'),
        mostRecentAppearanceAt: null,
      });
    });

    it('decodes a starting slot, keeping the raw position id', () => {
      expect(
        decodeStartingSlotRow({
          matchId: 'm_1',
          playerId: 'p_1',
          positionId: 999,
          formation: '4-2-3-1',
          kickoffAt: new Date('2026-08-20T19:00:00Z'),
        }).positionId,
      ).toBe(999);
      expect(
        decodeStartingSlotRow({
          matchId: 'm_1',
          playerId: 'p_1',
          positionId: null,
          formation: null,
          kickoffAt: new Date('2026-08-20T19:00:00Z'),
        }).positionId,
      ).toBeNull();
    });

    it('rejects malformed rows', () => {
      expect(() =>
        decodeStartingSlotRow({
          matchId: 'm_1',
          playerId: 'p_1',
          positionId: 1.5,
          formation: null,
          kickoffAt: new Date(),
        }),
      ).toThrow(TypeError);
      expect(() =>
        decodeClubMatchRow({
          matchId: 'm_1',
          leagueId: 'l_1',
          kickoffAt: 'not a date',
          hasTeamStatistics: true,
          formation: null,
          hasLineups: true,
          hasPlayerStatistics: true,
        }),
      ).toThrow(TypeError);
    });
  });
});
