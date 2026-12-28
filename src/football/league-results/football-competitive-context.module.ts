import { Module } from '@nestjs/common';
import { ClubCompetitiveContextService } from './club-competitive-context.service.js';
import { LeagueResultsReadRepository } from './league-results-read.repository.js';

/**
 * Read-only club competitive context over stored league results. Depends
 * only on the application's TypeORM DataSource, so it can be imported
 * without PitchAPI configuration. Used by the transfer analysis after its
 * agent run; not offered to the agent as a tool.
 */
@Module({
    providers: [LeagueResultsReadRepository, ClubCompetitiveContextService],
    exports: [LeagueResultsReadRepository, ClubCompetitiveContextService],
})
export class FootballCompetitiveContextModule {}
