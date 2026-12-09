import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { Position } from '../players/player.entity.js';

@Entity('academy_players')
export class AcademyPlayer {
  @PrimaryColumn({ type: 'varchar', length: 20 })
  playerId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'integer' })
  age: number;

  @Column({ type: 'varchar', length: 2 })
  position: Position;

  @Column({ type: 'integer', nullable: true })
  rating: number | null;

  @Column({ type: 'integer' })
  matchesAssessed: number;

  @Column({ type: 'integer', nullable: true })
  trainingAttendance: number | null;

  @Column({ type: 'integer', nullable: true })
  disciplinaryIncidents: number | null;

  @Column({ type: 'text', nullable: true })
  coachAssessment: string | null;
}