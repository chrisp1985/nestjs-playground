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

});