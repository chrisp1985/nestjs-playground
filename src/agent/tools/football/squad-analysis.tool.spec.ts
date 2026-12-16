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
    const tool = new SquadAnalysisTool(
        new SquadAnalysisService({
            loadEvidence,
        } as unknown as SquadAnalysisRepository),
    );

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
    });

    it('dispatches to the squad analysis service', async () => {
        await tool.execute({ clubId: 'c_1', season: SEASON, leagueId: 'l_1' });

        expect(loadEvidence).toHaveBeenCalledWith({
            clubId: 'c_1',
            season: SEASON,
            leagueId: 'l_1',
        });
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
            positions: {
                lineupStarts: 2,
                primary: {
                    position: 'goalkeeper',
                    starts: 1,
                    shareOfStartsPct: 50,
                    lastStartDate: '2026-08-01',
                },
                unknownStarts: 1,
                startedPctOfClubMatches: 100,
            },
            appearances: { matches: 2, starts: 2 },
        });
        expect(bench).toMatchObject({
            status: 'named_without_appearance',
            matchdaySquadsWithoutAppearance: 2,
            lastAppearanceDate: null,
            positions: { lineupStarts: 0, primary: null },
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
                        shareOfClubMatchesPct: 50,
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
        expect(result.positionMappingStatus).toBe('provisional');
        expect(result.coverage.startingSlots).toEqual({
            total: 2,
            mappedPosition: 1,
            missingPositionId: 0,
            unrecognisedPositionId: 1,
        });
        expect(result.limitations.map((l) => l.code)).toEqual(
            expect.arrayContaining([
                'observed_not_authoritative_squad',
                'historical_membership_not_current',
                'formation_slot_not_natural_position',
                'unknown_starting_positions',
            ]),
        );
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
