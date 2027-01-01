# nestjs-playground

NestJS 12 service (TypeScript, ES modules, Node 22, PostgreSQL 17 + pgvector). `README.md` has the detail; if it disagrees with the code, trust the code and say so.

## Safety: what needs approval

**Never make a live external or paid call without the user's explicit approval for that run.** Say what it calls and how many requests it may take. `.env` can hold real keys, and these all use it:

- `npm run start*`, and anything else that boots `AppModule`: starts three SQS consumers, which process real messages and can call Anthropic and Voyage.
- `npm run test:e2e`: the `academy`, `app` and `metrics` specs poll the real SQS queues.
- `npm run ingest:football`, `npm run ingest:league-results`: call PitchAPI and write to the database. No dry run.
- `npm run ingest:api-football`, `npm run map:api-football -- suggest-*`: call API-Football. `--dry-run` sends nothing and writes nothing.
- `npm run inspect:api-football`: calls API-Football, 10 requests at most. Stores no evidence, but records its requests in the ledger. `--dry-run` sends nothing and writes nothing.
- `scripts/test-*.ts`, `src/**/*-smoke.ts`: real PitchAPI, Voyage or Anthropic calls, despite the names.

Also:

- Never raise or bypass the API-Football budget (`api-football.limits.ts`, the `football_provider_requests` ledger).
- Never approve or reject an identity mapping yourself. That is a named person's decision.
- Don't print or commit `.env` values. `terraform`, `kubectl` and `scripts/deploy.sh` need approval too.

## Validation

| Command | Notes |
| --- | --- |
| `npm run lint` | oxlint. Existing warnings are known; add none |
| `npx tsc --noEmit --incremental false -p tsconfig.build.json` | Type check without touching `dist/`. Excludes specs |
| `npx vitest run <path>` | One spec or folder; use while working |
| `npm test` | All `*.spec.ts`, including `test/integration/`. Mocked: no database or keys. About 2 minutes |
| `npm run build` | Replaces `dist/`, which the ingestion commands run from |

CI runs lint, `npm test` and build, **not** e2e: say so when a change is covered only by e2e.

A database-only e2e spec needs the local container and its environment, for example:
`node --env-file=.env node_modules/vitest/vitest.mjs run --config vitest.config.e2e.ts test/api-football-evidence.e2e-spec.ts`.
First check that `DB_HOST` is local: these specs write and delete rows.

Don't run `npm run format`: about 200 files don't match Prettier, so it buries the change. Use `npx prettier --write <files you created>`.

## Architecture

`src/app.module.ts` wires the features: `players`, `academy`, `scouting`, `documents`, `embeddings`, `llm`, `agent`, `football`, `sqs`, `storage`, `metrics`, `health`.

Football module boundaries (keep them):

- `FootballAnalyticsModule`: read-only analytics over ingested data. This is what agent tools and HTTP use.
- `FootballCompetitiveContextModule`: read-only league standings.
- `FootballModule` (PitchAPI client, ingestion, writes) and `ApiFootballModule` (mapping, evidence ingestion): **command line only**. Never import either on a path from `AppModule`. `transfer-analysis.module.spec.ts` guards the transfer analysis side.
- `TransferAnalysisModule` → `AgentModule` → `FootballAnalyticsModule`. Dependencies run one way.
- All agent tools are registered in `AgentModule`; each workflow is limited by an allowlist in `agent-tool-sets.ts`. The club analysis has no candidate search on purpose.

Long analyses run through the SQS agent-execution worker under a lease, not in the HTTP request.

## TypeScript and NestJS conventions

- Relative imports end in `.js`; type-only imports use `import type`. `strict` is on.
- Match the file you edit: older code uses 4-space indentation, newer football code 2-space Prettier style.
- Logic goes in pure functions (`*.rules.ts`, `*.policy.ts`, `*.validation.ts`), SQL in `*.query.ts` / `*.repository.ts`, and services orchestrate.
- Swappable dependencies are abstract classes used as injection tokens (`LlmService`, `EmbeddingService`, `RecruitmentEvidenceSource`). Settings use `Symbol` tokens with factories.
- HTTP input is validated by DTOs and the global `ValidationPipe` (whitelist, unknown fields rejected). LLM, provider, file and stored data is validated at runtime, never cast.
- New environment variables go in `src/config/env.validation.ts`, `.env.example` and the README.
- New endpoints and fields must appear in the Swagger document (`src/swagger.spec.ts`).
- Specs sit beside the code as `*.spec.ts`; Vitest globals are on.

## Deterministic recruitment scoring

Under `src/football/transfer-analysis/`, **the application decides and the LLM explains**. The LLM proposes squad needs, whose evidence is verified, and may word the final list. It never sees the pool, and never picks, scores, excludes or orders players.

- Same input, same output: no randomness, locale-dependent sorting or clock reads in rules. `RecruitmentEvidenceService` fixes `assessedOn` once per analysis.
- Order: tier, ranking score, suitability score, evidence confidence, minutes, player ID (`compareRankingKeys`).
- Suitability, evidence confidence, feasibility and club preference stay separate. A preference (at most ±5 points) only reorders within a tier.
- Unscored weight is never redistributed: missing evidence can lower a suitability score, never raise it.
- `transfer-analysis.validation.ts` rechecks results against the same rules, so change rule, validation and tests together.
- Version every rule change: `SCORING_PROFILE_VERSION` for metrics, weights, benchmarks or scoring rules; `EVIDENCE_CONFIDENCE_THRESHOLDS.version`; `RECRUITMENT_RANKING_POLICY.version` for tiers or preference rules, adding the old one to `PREVIOUS_VERSIONS` while stored results must stay checkable.
- The numbers are uncalibrated heuristics. Never present them as probabilities, and never call a truncated pool a global top list.

## Evidence and unknown data

- **Unknown is not zero and not "no".** Keep `null` and `unknown` with their reason through SQL, mapping, scoring and wording. Missing evidence is never an adverse signal. An unknown fee needs review only when a maximum was requested.
- Every recruitment record needs `recordId`, `source`, a checkable `reference` and `asOfDate`. Never invent one, and never turn a market valuation or a past fee into a fee estimate.
- Stale, future-dated and superseded records are labelled and quoted, not used.
- No source outranks another: disagreement gives `unknown` (age) or `conflicting` (transfers), quoting every record. A failed lookup is `lookup_failed`, not "nothing found".
- PitchAPI IDs are canonical. API-Football evidence is stored under its own IDs and reaches a player or club only through an `approved` mapping, resolved on read. A name match alone is never an identity.
- Transfers are never inferred from appearances. If a player's latest API-Football transfer goes to an unmapped club, none of their API-Football transfers are used, because an older one would hide a recent move.
- Club recruitment profiles are configured assumptions, not verified club strategy.

## Database

- `db/init/*.sql` owns the schema; `synchronize` stays `false`. The scripts run only on an empty volume, so add a new numbered, idempotent file and document how to apply it to an existing database.
- Use bound parameters. Only fixed identifiers or allowlisted metrics may go into SQL text.
- Multi-query analytics reads share one `REPEATABLE READ` transaction; keep that.
- Ask before writing to, migrating or deleting from any database. `docker compose down -v` destroys all ingested data and the request ledger.

## Recruitment review

`/recruitment-review [scope]` runs a read-only review with the `recruitment-reviewer` subagent.
