import { Module, type Type } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { databaseConfig } from '../../config/database.config.js';
import { apiFootballEnvValidationSchema } from '../../config/env.validation.js';
import { buildTypeOrmOptions } from '../../config/typeorm.config.js';
import { ApiFootballArgsError } from './api-football.args.js';
import { ApiFootballModule } from './api-football.module.js';

/*
 * What the two API-Football commands share. They boot configuration, the
 * database connection and the API-Football module: no HTTP server, no queue
 * consumers and no PitchAPI client.
 */

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [databaseConfig],
      validationSchema: apiFootballEnvValidationSchema,
    }),
    TypeOrmModule.forRootAsync({
      inject: [databaseConfig.KEY],
      useFactory: buildTypeOrmOptions,
    }),
    ApiFootballModule,
  ],
})
class ApiFootballCliModule {}

export async function withApiFootball(
  work: (get: <T>(type: Type<T>) => T) => Promise<void>,
): Promise<void> {
  // Results go to stdout as JSON, so only problems are logged, to stderr.
  const app = await NestFactory.createApplicationContext(ApiFootballCliModule, {
    abortOnError: false,
    logger: ['error', 'warn'],
  });

  try {
    await work((type) => app.get(type));
  } finally {
    await app.close();
  }
}

export function runCommand(main: () => Promise<void>, usage: string): void {
  main().catch((error: unknown) => {
    if (error instanceof ApiFootballArgsError) {
      console.error(`${error.message}\n\n${usage}`);
    } else {
      console.error(
        error instanceof Error ? `${error.name}: ${error.message}` : error,
      );
    }

    process.exitCode = 1;
  });
}
