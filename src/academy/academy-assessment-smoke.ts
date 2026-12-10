import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { AcademyPromotionAssessmentService } from './academy-promotion-assessment.service.js';
import type { AgentEvent } from '../agent/types/agent-event.type.js';

async function main(): Promise<void> {
    const app = await NestFactory.createApplicationContext(
        AppModule,
        { abortOnError: false },
    );

    try {
        const service = app.get(
            AcademyPromotionAssessmentService,
        );

        const playerId =
            process.argv[2] ?? 'ACA-001';

        const startedAt = performance.now();

        console.log(
            `Starting promotion assessment for ${playerId}`,
        );

        const result = await service.assess(
            playerId,
            (event: AgentEvent) => {
                const elapsed = (
                    (performance.now() - startedAt) / 1000
                ).toFixed(2);

                console.log(
                    `[${elapsed}s] ${event.type}`,
                );

                console.dir(event, {
                    depth: null,
                });
            },
        );

        console.log('\nValidated promotion assessment:');

        console.dir(result.assessment, {
            depth: null,
        });

        console.log('\nExecution usage:');

        console.table(result.usage);
    } finally {
        await app.close();
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});