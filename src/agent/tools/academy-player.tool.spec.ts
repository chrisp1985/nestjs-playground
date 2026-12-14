import {
    describe,
    it,
    expect,
    vi,
    beforeEach,
} from 'vitest';
import { AcademyPlayerTool } from './academy-player.tool.js';
import type { AcademyService } from '../../academy/academy.service.js';
import { AcademyPlayer } from '../../academy/academy-player.entity.js';

describe('AcademyPlayerTool', () => {
    const academyService = {
        findOne: vi.fn<AcademyService['findOne']>(),
    };

    const tool = new AcademyPlayerTool(
        academyService as unknown as AcademyService,
    );

    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('retrieves the requested academy player', async () => {
        const player = Object.assign(
            new AcademyPlayer(),
            {
                playerId: 'ACA-001',
                name: 'Oliver Bennett',
                age: 19,
                position: 'MF',
                rating: 88,
                matchesAssessed: 22,
                trainingAttendance: 98,
                disciplinaryIncidents: 0,
                coachAssessment: 'Consistently strong performances.',
                mentoringSessions: 8,
                technicalReadiness: true,
                tacticalReadiness: true,
                physicalReadiness: true,
                consistentPerformance: true,
                professionalConductAssessment: 'Excellent professionalism.',
                feedbackAssessment: 'Responds constructively to feedback.',                
            },
        );

        academyService.findOne.mockResolvedValue(player);

        const result = await tool.execute({
            playerId: 'ACA-001',
        });

        expect(result).toEqual({
            playerId: 'ACA-001',
            name: 'Oliver Bennett',
            age: 19,
            position: 'MF',
            rating: 88,
            matchesAssessed: 22,
            trainingAttendance: 98,
            disciplinaryIncidents: 0,
            coachAssessment: 'Consistently strong performances.',
            mentoringSessions: 8,
            technicalReadiness: true,
            tacticalReadiness: true,
            physicalReadiness: true,
            consistentPerformance: true,
            professionalConductAssessment: 'Excellent professionalism.',
            feedbackAssessment: 'Responds constructively to feedback.',            
        });
        expect(academyService.findOne)
            .toHaveBeenCalledWith('ACA-001');
    });

    it.each([
        null,
        undefined,
        {},
        { playerId: 123 },
        { playerId: '' },
        { playerId: '   ' },
        { playerId: 'ACA-001', unexpected: true },
    ])('rejects invalid input: %j', async (input) => {
        await expect(tool.execute(input))
            .rejects.toThrow('A valid playerId is required');

        expect(academyService.findOne)
            .not.toHaveBeenCalled();
    });

    it('propagates service errors', async () => {
        academyService.findOne.mockRejectedValue(
            new Error('Player not found'),
        );

        await expect(
            tool.execute({ playerId: 'ACA-999' }),
        ).rejects.toThrow('Player not found');
    });
});