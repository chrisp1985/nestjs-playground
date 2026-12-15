import type { ConfigType } from '@nestjs/config';
import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { AcademyPlayer } from '../academy/academy-player.entity.js';
import { AgentRunEvent } from '../agent/runs/agent-run-event.entity.js';
import { AgentRun } from '../agent/runs/agent-run.entity.js';
import { DocumentUpload } from '../documents/document-upload.entity.js';
import { Player } from '../players/player.entity.js';
import { ScoutingReport } from '../scouting/entities/scouting-report.entity.js';
import type { databaseConfig } from './database.config.js';

/**
 * TypeORM options shared by the HTTP application and standalone runners.
 * The schema is managed by db/init, so it is never synchronised.
 */
export function buildTypeOrmOptions(
  db: ConfigType<typeof databaseConfig>,
): TypeOrmModuleOptions {
  return {
    type: 'postgres',
    host: db.host,
    port: db.port,
    database: db.name,
    username: db.user,
    password: db.password,
    entities: [
      Player,
      ScoutingReport,
      DocumentUpload,
      AcademyPlayer,
      AgentRun,
      AgentRunEvent,
    ],
    parseInt8: true,
    synchronize: false,
  };
}
