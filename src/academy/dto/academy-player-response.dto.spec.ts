import { describe, expect, it } from 'vitest';
import { AcademyPlayerDto } from './academy-player-response.dto.js';
import type { AcademyPlayer } from '../academy-player.entity.js';

describe('AcademyPlayerDto', () => {
    const player: AcademyPlayer = {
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
    };

    it('maps all academy player properties', () => {
        const result = AcademyPlayerDto.fromEntity(player);
        expect(result).toEqual(player);
    });

    it('preserves null evidence fields', () => {
        const nullFields = {
            ...player,
            rating: null,
            trainingAttendance: null,
            disciplinaryIncidents: null,
            coachAssessment: null,
            mentoringSessions: null,
            technicalReadiness: null,
            tacticalReadiness: null,
            physicalReadiness: null,
            consistentPerformance: null,
            professionalConductAssessment: null,
            feedbackAssessment: null,
        };

        const result = AcademyPlayerDto.fromEntity(nullFields);

        expect(result).toEqual(nullFields);
    });

    it('excludes internal entity properties', () => {
        const playerWithInternalNotes = {
        ...player,
        confidentialCoachNotes: 'Internal discussion only.',
        };
        const result = AcademyPlayerDto.fromEntity(playerWithInternalNotes);
        expect(result).toEqual(player);
    });
    
    it('preserves negative readiness and zero mentoring sessions', () => {
        const evidence = {
            ...player,
            mentoringSessions: 0,
            physicalReadiness: false,
            technicalReadiness: false,
        };

        const result = AcademyPlayerDto.fromEntity(evidence);

        expect(result.mentoringSessions).toBe(0);
        expect(result.physicalReadiness).toBe(false);
        expect(result.technicalReadiness).toBe(false);
    });
});