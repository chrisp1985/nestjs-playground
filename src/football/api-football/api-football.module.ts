import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ApiFootballRequestBudget } from './api-football-request-budget.js';
import { ApiFootballClient } from './api-football.client.js';
import { TeamListingDiagnosticService } from './diagnostics/team-listing-diagnostic.service.js';
import { IdentityMappingRepository } from './identity/identity-mapping.repository.js';
import { IdentitySuggestionService } from './identity/identity-suggestion.service.js';
import { ApiFootballIngestionService } from './ingestion/api-football-ingestion.service.js';
import { EvidenceRepository } from './ingestion/evidence.repository.js';

/**
 * API-Football mapping and ingestion, for the command line only. The HTTP
 * application does not import it: an analysis reads the stored evidence
 * through ApiFootballRecruitmentEvidenceSource, and sends no request.
 */
@Module({
  imports: [ConfigModule],
  providers: [
    ApiFootballRequestBudget,
    ApiFootballClient,
    IdentityMappingRepository,
    IdentitySuggestionService,
    EvidenceRepository,
    ApiFootballIngestionService,
    TeamListingDiagnosticService,
  ],
  exports: [
    ApiFootballRequestBudget,
    ApiFootballClient,
    IdentityMappingRepository,
    IdentitySuggestionService,
    ApiFootballIngestionService,
    TeamListingDiagnosticService,
  ],
})
export class ApiFootballModule {}
