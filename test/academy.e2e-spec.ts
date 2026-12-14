import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import type { AcademyPlayerDto } from '../src/academy/dto/academy-player-response.dto.js';

describe('Academy (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns academy players ordered by playerId', async () => {
    const response = await request(app.getHttpServer())
      .get('/academy/players')
      .expect(200);

    const players: AcademyPlayerDto[] = response.body;

    expect(players).toHaveLength(6);

    expect(players.map(player => player.playerId)).toEqual([
      'ACA-001',
      'ACA-002',
      'ACA-003',
      'ACA-004',
      'ACA-005',
      'ACA-006',
    ]);
  });

  it('returns an individual academy player', async () => {
    const response = await request(app.getHttpServer())
      .get('/academy/players/ACA-001')
      .expect(200);

    expect(response.body).toMatchObject({
      playerId: 'ACA-001',
      name: 'Oliver Bennett',
      rating: 88,
      trainingAttendance: 98,
      disciplinaryIncidents: 0,
      mentoringSessions: 8,
      technicalReadiness: true,
      tacticalReadiness: true,
      physicalReadiness: true,
      consistentPerformance: true,
      professionalConductAssessment: expect.any(String),
      feedbackAssessment: expect.any(String),      
    });
  });

  it('preserves missing evidence in the HTTP response', async () => {
    const response = await request(app.getHttpServer())
      .get('/academy/players/ACA-003')
      .expect(200);

    expect(response.body).toMatchObject({
      playerId: 'ACA-003',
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
    });
  });

  it('returns a consistent error for an unknown player', async () => {
    const response = await request(app.getHttpServer())
      .get('/academy/players/ACA-999')
      .expect(404);

    expect(response.body).toMatchObject({
      statusCode: 404,
      error: 'Not Found',
      message: 'Academy player ACA-999 not found',
      path: '/academy/players/ACA-999',
      requestId: expect.any(String),
    });

    expect(response.headers['x-request-id'])
      .toBe(response.body.requestId);
  });

  it('preserves negative readiness evidence in the HTTP response', async () => {
      const response = await request(app.getHttpServer())
          .get('/academy/players/ACA-005')
          .expect(200);

      expect(response.body).toMatchObject({
          playerId: 'ACA-005',
          mentoringSessions: 9,
          technicalReadiness: true,
          physicalReadiness: false,
      });
  });  
});