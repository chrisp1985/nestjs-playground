import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from 'typeorm';
import { AcademyService } from './academy.service.js';
import type { AcademyPlayer } from './academy-player.entity.js';
import { NotFoundException } from '@nestjs/common';

describe('AcademyService', () => {
  const player1: AcademyPlayer = {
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
    professionalConductAssessment: 'Decent professionalism.',
    feedbackAssessment: 'Responds constructively to feedback.',    
  };

  const player2: AcademyPlayer = {
    playerId: 'ACA-002',
    name: 'Jo Brick',
    age: 17,
    position: 'MF',
    rating: 67,
    matchesAssessed: 22,
    trainingAttendance: 67,
    disciplinaryIncidents: 4,
    coachAssessment: 'Sub-par performances.',
    mentoringSessions: 6,
    technicalReadiness: true,
    tacticalReadiness: true,
    physicalReadiness: true,
    consistentPerformance: true,
    professionalConductAssessment: 'Excellent professionalism.',
    feedbackAssessment: 'Responds somewhat well to feedback.',    
  };

  const repository = {
    find: vi.fn(),
    findOneBy: vi.fn(),
  };

  let service: AcademyService;

  beforeEach(() => {
    vi.resetAllMocks();

    service = new AcademyService(
      repository as unknown as Repository<AcademyPlayer>,
    );
  });

    it('returns all academy players', async () => {
        repository.find.mockResolvedValueOnce([player1]);
        expect(await service.findAll()).toEqual([player1]);
    });

    it('requests players ordered by playerId ascending', async () => {
      repository.find.mockResolvedValueOnce([player1, player2]);

      await service.findAll();

      expect(repository.find).toHaveBeenCalledWith({
        order: {
          playerId: 'ASC',
        },
      });
    });

    it('returns an academy player by ID', async () => {
      repository.findOneBy.mockResolvedValueOnce(player1);

      expect(await service.findOne(player1.playerId))
        .toEqual(player1);

      expect(repository.findOneBy).toHaveBeenCalledWith({
        playerId: player1.playerId,
      });
    });

    it('throws NotFoundException when a player does not exist', async () => {
      repository.findOneBy.mockResolvedValueOnce(null);

      await expect(
        service.findOne('fakeplayerId'),
      ).rejects.toThrow(NotFoundException);
    });
});