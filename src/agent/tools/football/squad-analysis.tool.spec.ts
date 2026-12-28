import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OBSERVED_POSITIONS } from '../../../football/squad/position-mapping.js';
import type {
    SquadAnalysisRepository,
    SquadEvidence,
} from '../../../football/squad/squad-analysis.repository.js';
import { SquadAnalysisService } from '../../../football/squad/squad-analysis.service.js';
import { emptyPlayerAggregate } from '../../../football/statistics/player-aggregation.query.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import { SquadAnalysisTool } from './squad-analysis.tool.js';

const SEASON = '2026/2027';
const day = (n: number) => new Date(Date.UTC(2026, 7, n, 15));

function evidence(): SquadEvidence {
    return {
        club: { clubId: 'c_1', name: 'Club One', imageUrl: null },
        matches: [1, 2].map((n) => ({
            matchId: `m_${n}`,
            leagueId: 'l_1',
            kickoffAt: day(n),
            hasTeamStatistics: true,
            formation: '4-3-3',
            hasLineups: true,
            hasPlayerStatistics: true,
        })),
        members: [
            {
                playerId: 'p_gk',
                name: 'Keeper',
                imageUrl: null,
                matchdaySquads: 2,
                withoutAppearance: 0,
                withoutLineupEntry: 0,
                withoutPlayerStatistics: 0,
                mostRecentNamedAt: day(2),
                mostRecentAppearanceAt: day(2),
            },
            {
                playerId: 'p_bench',
                name: 'Bench',
                imageUrl: null,
                matchdaySquads: 2,
                withoutAppearance: 2,
                withoutLineupEntry: 0,
                withoutPlayerStatistics: 0,
                mostRecentNamedAt: day(2),
                mostRecentAppearanceAt: null,
            },
        ],
        startingSlots: [
            {
                matchId: 'm_1',
                playerId: 'p_gk',
                positionId: 11,
                formation: '4-3-3',
                kickoffAt: day(1),
            },
            {
                matchId: 'm_2',
                playerId: 'p_gk',
                positionId: 999,
                formation: '4-3-3',
                kickoffAt: day(2),
            },
        ],
        aggregates: [
            {
                ...emptyPlayerAggregate('p_gk'),
                appearances: 2,
                starts: 2,
                matchesWithLineupData: 2,
                minutesPlayed: { total: 180, matchesWithData: 2 },
            },
        ],
    };
}

describe('SquadAnalysisTool', () => {
    const loadEvidence = vi.fn<SquadAnalysisRepository['loadEvidence']>();
    const service = new SquadAnalysisService({
        loadEvidence,
    } as unknown as SquadAnalysisRepository);
    const tool = new SquadAnalysisTool(service);

    beforeEach(() => {
        vi.resetAllMocks();
        loadEvidence.mockResolvedValue(evidence());
    });

    it('defines a strict schema that names the observed positions', () => {
        expect(tool.definition.name).toBe('get_squad_analysis');
        expect(tool.definition.input_schema).toMatchObject({
            required: ['clubId', 'season'],
            additionalProperties: false,
        });
        expect(
            Object.keys(tool.definition.input_schema.properties ?? {}),
        ).toEqual(['clubId', 'season', 'leagueId']);
        for (const position of OBSERVED_POSITIONS) {
            expect(tool.definition.description).toContain(position);
        }
        expect(tool.definition.description).toMatch(
            /NOT the registered or current squad/,
        );
        expect(tool.definition.description).toMatch(
            /not natural, preferred or registered positions/,
        );
        expect(tool.definition.description).toContain(
            'player metric ids appearances, starts and minutesPlayed.',
        );
    });

    it('dispatches to the squad analysis service', async () => {
        await tool.execute({ clubId: 'c_1', season: SEASON, leagueId: 'l_1' });

        expect(loadEvidence).toHaveBeenCalledWith({
            clubId: 'c_1',
            season: SEASON,
            leagueId: 'l_1',
        });
    });

    it('retains the original service result, querying once', async () => {
        const input = { clubId: 'c_1', season: SEASON };
        const { result, evidence: retained } =
            await tool.executeWithEvidence(input);
        const original = retained!.value;

        expect(loadEvidence).toHaveBeenCalledTimes(1);
        expect(original).toEqual(await service.analyseSquad(input));
        // Per-player metrics are in the original only.
        expect(original.observedSquad[0]).toHaveProperty('core');
        expect(result.observedSquad[0]).not.toHaveProperty('core');
        expect(result).toEqual(await tool.execute(input));
    });

    it('returns a compact, JSON-serialisable squad with its evidence', async () => {
        const result = await tool.execute({ clubId: 'c_1', season: SEASON });

        expect(JSON.parse(JSON.stringify(result))).toEqual(result);
        expect(JSON.stringify(result)).not.toContain('imageUrl');
        expect(result.club).toEqual({ clubId: 'c_1', name: 'Club One' });
        expect(result.matches).toEqual({
            total: 2,
            earliestDate: '2026-08-01',
            latestDate: '2026-08-02',
            leagueIds: ['l_1'],
            formations: [{ formation: '4-3-3', matches: 2 }],
        });

        const [keeper, bench] = result.observedSquad;

        expect(keeper).toMatchObject({
            playerId: 'p_gk',
            status: 'appeared',
            lastNamedDate: '2026-08-02',
            lastAppearanceDate: '2026-08-02',
            primaryPosition: 'goalkeeper',
            // The second start's position is unknown, so no tie.
            primaryTied: false,
            startedPctOfClubMatches: 100,
            appearances: {
                matches: 2,
                starts: 2,
                matchesWithLineupData: 2,
                minutesPlayed: { total: 180, matchesWithData: 2 },
            },
        });
        expect(bench).toEqual({
            playerId: 'p_bench',
            name: 'Bench',
            status: 'named_without_appearance',
            matchdaySquads: 2,
            matchdaySquadsWithoutAppearance: 2,
            lastNamedDate: '2026-08-02',
            lastAppearanceDate: null,
            // No appearance: counts are zero, minutes stay unreported.
            appearances: expect.objectContaining({ matches: 0, starts: 0 }),
            primaryPosition: null,
            primaryTied: false,
            startedPctOfClubMatches: 0,
        });

        const { positionalAnalysis } = result;

        expect(positionalAnalysis.observedPositions).toEqual([
            {
                position: 'goalkeeper',
                distinctPlayers: 1,
                totalStarts: 1,
                matchesWithStarter: 1,
                players: [
                    {
                        playerId: 'p_gk',
                        name: 'Keeper',
                        starts: 1,
                        shareOfPositionStartsPct: 100,
                        lastStartDate: '2026-08-01',
                    },
                ],
            },
        ]);
        // Positions without a start are still reported, compactly.
        expect(positionalAnalysis.positionsWithoutStarts).toEqual(
            OBSERVED_POSITIONS.filter((p) => p !== 'goalkeeper'),
        );
        expect(positionalAnalysis.unknown?.totalStarts).toBe(1);
        expect(positionalAnalysis.unknownEvidence).toEqual({
            missingPositionId: 0,
            unrecognisedPositionIds: [{ positionId: 999, starts: 1 }],
        });
        expect(result.coverage.startingSlots).toEqual({
            total: 2,
            mappedPosition: 1,
            missingPositionId: 0,
            unrecognisedPositionId: 1,
        });
        // Standing caveats are codes, explained once in the description;
        // data-dependent limitations keep their messages.
        expect(result.standingLimitations).toEqual([
            'observed_not_authoritative_squad',
            'historical_membership_not_current',
            'absence_not_interpreted',
            'formation_slot_not_natural_position',
            'minutes_not_attributed_to_positions',
            'provisional_position_mapping',
            'no_depth_judgement',
        ]);
        expect(result.limitations).toEqual([
            {
                code: 'unknown_starting_positions',
                message: expect.stringContaining('1 of 2 starting slots'),
            },
        ]);
    });

    it('leaves per-player metrics to get_player_statistics', async () => {
        const result = await tool.execute({ clubId: 'c_1', season: SEASON });
        const [keeper] = result.observedSquad;

        // Summaries carry no metric tables, coverage blocks or duplicated
        // position frequencies (those are in positionalAnalysis).
        for (const field of [
            'totals',
            'per90',
            'averages',
            'weightedAverages',
            'coverage',
            'positions',
        ]) {
            expect(keeper).not.toHaveProperty(field);
        }
        expect(tool.definition.description).toContain('get_player_statistics');
        expect(tool.definition.description).toMatch(
            /no\s+per-player performance metrics/,
        );
    });

    it('preserves unreported minutes as null, not zero', async () => {
        const base = evidence();

        loadEvidence.mockResolvedValue({
            ...base,
            aggregates: [
                {
                    ...base.aggregates[0],
                    minutesPlayed: { total: null, matchesWithData: 0 },
                },
            ],
        });

        const result = await tool.execute({ clubId: 'c_1', season: SEASON });

        expect(result.observedSquad[0].appearances.minutesPlayed).toEqual({
            total: null,
            matchesWithData: 0,
        });
    });

    it('reports a known club without matches with its limitation', async () => {
        loadEvidence.mockResolvedValue({
            ...evidence(),
            matches: [],
            members: [],
            startingSlots: [],
            aggregates: [],
        });

        const result = await tool.execute({ clubId: 'c_1', season: '1999/2000' });

        expect(result.observedSquad).toEqual([]);
        expect(result.limitations.map((l) => l.code)).toContain(
            'no_ingested_matches',
        );
    });

    it('reports an unknown club as not_found', async () => {
        loadEvidence.mockResolvedValue(null);

        const error = await tool
            .execute({ clubId: 'c_missing', season: SEASON })
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(AgentToolError);
        expect(error).toMatchObject({
            code: 'not_found',
            message: expect.stringContaining('"c_missing"'),
        });
    });

    it.each([
        [{ season: SEASON }],
        [{ clubId: 'c_1', season: SEASON, playerId: 'p_1' }],
        [{ clubId: 'c_1', season: SEASON, leagueId: ['l_1'] }],
        [{ clubId: '', season: SEASON }],
    ])('rejects malformed arguments %o', async (input) => {
        const error = await tool
            .execute(input)
            .catch((caught: unknown) => caught);

        expect(error).toMatchObject({ code: 'invalid_input' });
        expect(loadEvidence).not.toHaveBeenCalled();
    });

    it('propagates service failures as internal errors', async () => {
        loadEvidence.mockRejectedValue(new Error('relation does not exist'));

        const error = await tool
            .execute({ clubId: 'c_1', season: SEASON })
            .catch((caught: unknown) => caught);

        expect(error).not.toBeInstanceOf(AgentToolError);
    });
});
