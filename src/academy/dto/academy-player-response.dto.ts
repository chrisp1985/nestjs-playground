import { ApiProperty } from '@nestjs/swagger';
import {
  POSITIONS,
  type Position,
} from '../../players/player.entity.js';
import type { AcademyPlayer } from '../academy-player.entity.js';

export class AcademyPlayerDto {
  @ApiProperty({
    description: 'Unique academy player identifier',
    example: 'ACA-001',
  })
  playerId: string;

  @ApiProperty({
    description: 'Player name',
    example: 'Oliver Bennett',
  })
  name: string;

  @ApiProperty({
    description: 'Player age',
    type: 'integer',
    example: 19,
  })
  age: number;

  @ApiProperty({
    description: 'Playing position',
    enum: POSITIONS,
    example: 'MF',
  })
  position: Position;

  @ApiProperty({
    description: 'Overall player rating out of 100',
    type: 'integer',
    nullable: true,
    minimum: 0,
    maximum: 100,
    example: 88,
  })
  rating: number | null;

  @ApiProperty({
    description: 'Number of matches assessed',
    type: 'integer',
    minimum: 0,
    example: 22,
  })
  matchesAssessed: number;

  @ApiProperty({
    description: 'Training attendance percentage',
    type: 'integer',
    nullable: true,
    minimum: 0,
    maximum: 100,
    example: 98,
  })
  trainingAttendance: number | null;

  @ApiProperty({
    description: 'Number of recorded disciplinary incidents',
    type: 'integer',
    nullable: true,
    minimum: 0,
    example: 0,
  })
  disciplinaryIncidents: number | null;

  @ApiProperty({
    description: 'Qualitative assessment from the coach',
    type: String,
    nullable: true,
    example: 'Consistently strong performances.',
  })
  coachAssessment: string | null;

  static fromEntity(player: AcademyPlayer): AcademyPlayerDto {
    return {
      playerId: player.playerId,
      name: player.name,
      age: player.age,
      position: player.position,
      rating: player.rating,
      matchesAssessed: player.matchesAssessed,
      trainingAttendance: player.trainingAttendance,
      disciplinaryIncidents: player.disciplinaryIncidents,
      coachAssessment: player.coachAssessment,
    };
  }
}