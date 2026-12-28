import { describe, expect, it } from 'vitest';
import { CompetitiveContextAssessmentService } from './competitive-context-assessment.service.js';
import {
  found,
  SEASON,
  storedLeague,
  type Form,
} from '../../../../test/support/competitive-context.fixtures.js';
import type { ClubLeagueScope } from './competitive-context.scope.js';
import type { LeagueStandingsLookup } from './league-standings-evidence.service.js';

const service = new CompetitiveContextAssessmentService();

const club = (clubId: string, leagueId = 'l_1'): ClubLeagueScope => ({
  status: 'resolved',
  club: { clubId, name: `Club ${clubId}` },
  league: { leagueId, name: null },
});

function assess(
  leagues: Record<string, LeagueStandingsLookup>,
  target = club('target'),
  candidate = club('seller'),
) {
  return service.assess({
    season: SEASON,
    target,
    candidate,
    standings: new Map(Object.entries(leagues)),
  });
}

const sameLeague = (form: Form) =>
  assess({ l_1: found(storedLeague('l_1', form)) });

describe('CompetitiveContextAssessmentService', () => {
  describe('clubs in the same league', () => {
    it('reports a lower-performing recruiting club as a possible barrier only', () => {
      const context = sameLeague({ target: 'WLLLL', seller: 'WWWWD' });

      expect(context).toMatchObject({
        basis: 'calculated_from_results',
        season: SEASON,
        evidenceAvailability: 'complete',
        targetClub: {
          status: 'available',
          reason: null,
          club: { clubId: 'target', name: 'Club target' },
          league: { leagueId: 'l_1', name: 'League l_1' },
          standing: { played: 5, won: 1, lost: 4, points: 3 },
          coverage: {
            resultsCounted: 10,
            earliestResultDate: '2026-08-01',
            latestResultDate: '2026-08-05',
            fetchedDate: '2026-12-01',
          },
        },
        candidateClub: {
          standing: { position: 1, points: 13, pointsPerGame: 2.6 },
        },
        comparison: {
          kind: 'same_league',
          performance: 'target_lower',
          pointsPerGameDifference: -2,
        },
        sportingBarrier: { status: 'possible' },
      });
      expect(context.comparison).toMatchObject({
        positionDifference: context.targetClub.standing!.position - 1,
        summary: expect.stringContaining('0.60 points per game'),
      });
      expect(context.sportingBarrier.statement).toContain(
        'does not show that the player is unwilling or unavailable',
      );
    });

    it('indicates no barrier, and no willingness, for a higher-performing club', () => {
      const context = sameLeague({ target: 'WWWWW', seller: 'DDDDD' });

      expect(context.comparison).toMatchObject({
        performance: 'target_higher',
        pointsPerGameDifference: 2,
      });
      expect(context.sportingBarrier).toEqual({
        status: 'not_indicated',
        statement: expect.stringContaining(
          'does not show that the player is willing or available',
        ),
      });
    });

    it('treats equal points per game as level whatever the position', () => {
      const context = sameLeague({ target: 'WDLWDL', seller: 'WDLWDLWDL' });

      expect(context.comparison).toMatchObject({
        performance: 'level',
        pointsPerGameDifference: 0,
      });
      expect(
        (context.comparison as { positionDifference: number })
          .positionDifference,
      ).toBeGreaterThan(0);
      expect(context.sportingBarrier.status).toBe('not_indicated');
    });

    it('reports conflicting position and points per game as mixed', () => {
      // 9 points from 9 matches rank above 7 points from 5.
      const context = sameLeague({ target: 'WWWLLLLLL', seller: 'WWDLL' });

      expect(context.comparison).toMatchObject({
        performance: 'mixed',
        pointsPerGameDifference: -0.4,
      });
      expect(context.sportingBarrier.status).toBe('not_indicated');
      expect(context.limitations).toContainEqual(
        expect.stringContaining('Club seller has played 4 fewer'),
      );
    });
  });

  it('reports clubs of different leagues without comparing them', () => {
    const context = assess(
      {
        l_1: found(storedLeague('l_1', { target: 'LLLLL' })),
        l_2: found(storedLeague('l_2', { seller: 'WWWWW' })),
      },
      club('target', 'l_1'),
      club('seller', 'l_2'),
    );

    expect(context.evidenceAvailability).toBe('complete');
    expect(context.targetClub.standing?.pointsPerGame).toBe(0);
    expect(context.candidateClub.standing?.pointsPerGame).toBe(3);
    // No difference and no verdict, even for opposite ends of the tables.
    expect(context.comparison).toEqual({
      kind: 'cross_league',
      summary: expect.stringContaining('League l_2'),
    });
    expect(context.sportingBarrier.status).toBe('not_assessed');
    expect(context.limitations).toContain(
      'The relative strength of the two leagues is not assessed.',
    );
  });

  describe('missing evidence', () => {
    const target = storedLeague('l_1', { target: 'WWWWW' });

    it.each<[string, LeagueStandingsLookup | undefined, string]>([
      ['no_stored_results', { status: 'not_stored' }, 'may be unknown'],
      ['lookup_failed', { status: 'failed' }, 'technical failure'],
      ['lookup_failed', undefined, 'technical failure'],
      [
        'club_not_in_results',
        found(storedLeague('l_2', { other: 'W' })),
        'has no result',
      ],
      ['club_not_in_results', found(storedLeague('l_2', {})), 'has no result'],
    ])('reports %s for the club concerned', (reason, lookup, message) => {
      const context = assess(
        { l_1: found(target), ...(lookup && { l_2: lookup }) },
        club('target', 'l_1'),
        club('seller', 'l_2'),
      );

      expect(context).toMatchObject({
        evidenceAvailability: 'partial',
        targetClub: { status: 'available' },
        candidateClub: {
          status: 'unavailable',
          reason,
          club: { clubId: 'seller' },
          league: { leagueId: 'l_2' },
          standing: null,
        },
        comparison: { kind: 'not_compared' },
        sportingBarrier: { status: 'not_assessed' },
      });
      expect(context.limitations).toContainEqual(
        expect.stringContaining(message),
      );
    });

    it('chooses no club when the candidate club is ambiguous', () => {
      const context = assess({ l_1: found(target) }, undefined, {
        status: 'ambiguous_club',
      });

      expect(context.candidateClub).toEqual({
        status: 'unavailable',
        reason: 'ambiguous_club',
        club: null,
        league: null,
        standing: null,
        coverage: null,
      });
      expect(context.comparison.kind).toBe('not_compared');
    });

    it('keeps the club but no standing when its league is ambiguous', () => {
      const context = assess(
        { l_1: found(target) },
        {
          status: 'ambiguous_league',
          club: { clubId: 'target', name: 'Club target' },
        },
        { status: 'ambiguous_club' },
      );

      expect(context.evidenceAvailability).toBe('none');
      expect(context.targetClub).toMatchObject({
        reason: 'ambiguous_league',
        club: { clubId: 'target' },
        league: null,
      });
    });

    it('shows a standing on too few matches without comparing it', () => {
      const context = sameLeague({ target: 'LLLL', seller: 'WWWWW' });

      expect(context).toMatchObject({
        evidenceAvailability: 'partial',
        targetClub: {
          status: 'insufficient_coverage',
          reason: null,
          standing: { played: 4, points: 0 },
        },
        comparison: { kind: 'not_compared' },
        sportingBarrier: { status: 'not_assessed' },
      });
      expect(context.limitations).toContainEqual(
        expect.stringContaining('Club target has only 4 counted matches'),
      );
    });

    it('states once how many finished matches a shared league leaves out', () => {
      const context = assess({
        l_1: found(
          storedLeague(
            'l_1',
            { target: 'WWWWW', seller: 'WWWWW' },
            { excludedMissingScore: 2, excludedInvalidKickoff: 1 },
          ),
        ),
      });

      expect(context.targetClub.coverage?.finishedMatchesExcluded).toBe(3);
      expect(
        context.limitations.filter((item) => item.startsWith('3 finished')),
      ).toHaveLength(1);
    });
  });

  it('is deterministic, serialisable, and always states what standings cannot show', () => {
    const form = { target: 'WLLLL', seller: 'WWWWD' };
    const context = sameLeague(form);

    expect(sameLeague(form)).toEqual(context);
    expect(JSON.parse(JSON.stringify(context))).toEqual(context);
    expect(context.limitations.slice(0, 2)).toEqual([
      expect.stringContaining('not official tables'),
      expect.stringContaining('do not establish financial feasibility'),
    ]);
  });
});
