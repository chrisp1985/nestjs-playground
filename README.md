# nestjs-playground

This is a small [NestJS](https://nestjs.com) backend web service for me to experiment with Nest. It exposes health-style status endpoints and a player CRUD API backed by PostgreSQL, with filtering, sorting, pagination, request validation and Swagger docs. The database is seeded with the same base set of World Cup player data used by the `springbootplay` project.

It can also generate scouting reports. You ask for a report on a player and the request goes onto an SQS queue. A consumer picks it up, gets the player's scouting data, and has Claude analyse it along with the player's Premier League stats. The finished report is saved to Postgres. See [Scouting reports](#scouting-reports).

The latest work is about grounding those reports in the club's actual scouting policy rather than whatever Claude thinks is sensible. Policy PDFs are read, split into chunks, turned into embeddings and stored in Postgres with pgvector. When a report is processed, `PolicyContextService` pulls back the policy chunks closest in meaning to a promotion query, and those chunks (with their document, version and page) are what Claude is given as policy. This replaced the old hard-coded list. See [Policy documents and embeddings](#policy-documents-and-embeddings).

## Tech stack

- NestJS 12 (TypeScript, ES modules) on the Express platform
- PostgreSQL 17 with the [pgvector](https://github.com/pgvector/pgvector) extension (`pgvector/pgvector:pg17` image), run locally via Docker Compose
- TypeORM for database access
- class-validator / class-transformer for request validation
- `@nestjs/swagger` for OpenAPI docs and Swagger UI
- `@aws-sdk/client-sqs` for the scouting request queue (queue created with Terraform in `infra/sqs/`)
- `@anthropic-ai/sdk` for LLM analysis of scouting reports, using structured (JSON schema) output
- `@nestjs/axios` for calls to the upstream scouting service, with retries and a deadline
- `pdf-parse` for pulling text out of policy PDFs
- [Voyage AI](https://www.voyageai.com) for embeddings (called directly over HTTP with axios)
- `prom-client` for Prometheus metrics at `/metrics`
- Vitest + Supertest for tests, oxlint for linting, Prettier for formatting

## Prerequisites

- Node.js 22 (22.22.3 or later recommended; older 22.x versions work but print engine warnings during install)
- Docker Desktop (or another Docker engine with Compose v2)
- For scouting reports: AWS credentials with access to the scouting SQS queue (create it with `terraform apply` in `infra/sqs/`, which also creates a dead-letter queue), and an Anthropic API key if you want real LLM output rather than the fake
- For real embeddings: a Voyage AI API key. Without one, set `EMBEDDING_PROVIDER=fake`

## Getting started

```bash
# 1. Install dependencies
npm install

# 2. Create your local config (gitignored), then fill in SCOUTING_QUEUE_URL
#    and either set LLM_PROVIDER=fake or add your Anthropic key and model
cp .env.example .env

# 3. Start the database (first run creates the schema and seeds 50 players)
docker compose up -d

# 4. Start the service in watch mode
npm run start:dev
```

The service listens on **http://localhost:8082**. Check it is up:

```bash
curl http://localhost:8082/status
# {"status":"up"}
```

Then open **http://localhost:8082/api** to browse and try out the API in Swagger UI.

The service connects to the database on startup, so start Postgres before the app. It also starts polling the scouting SQS queue as soon as it boots. To produce scouting reports locally, run the mock upstream service too (`node scripts/mock-scouting.cjs`).

## API

### Swagger / OpenAPI

| URL                                                              | What it is                                                        |
| ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| [http://localhost:8082/api](http://localhost:8082/api)           | Swagger UI: interactive docs with "Try it out" for every endpoint |
| [http://localhost:8082/api-json](http://localhost:8082/api-json) | Raw OpenAPI 3 document: import into Postman, or generate a client |

The document is built from decorators on the controllers and DTOs (`@ApiProperty`, `@ApiOkResponse`, etc.), so it lists each field's validation rules and each endpoint's possible responses. Setup lives in `src/swagger.ts`. Swagger is currently served in every environment, including Kubernetes.

### Endpoints

| Method | Path                          | Description                                 | Response                        |
| ------ | ----------------------------- | ------------------------------------------- | ------------------------------- |
| GET    | `/status`                     | Liveness check                              | `{"status":"up"}`               |
| GET    | `/health/ready`               | Readiness: pings the database               | JSON, 200 or 503                |
| GET    | `/players`                    | Players, filtered, sorted and paginated     | Paginated JSON                  |
| GET    | `/players/:id`                | One player by player number                 | JSON, 200 or 404                |
| POST   | `/players`                    | Create a player                             | JSON, 201 or 400                |
| PATCH  | `/players/:id`                | Update some of a player's fields            | JSON, 200, 400 or 404           |
| DELETE | `/players/:id`                | Delete a player                             | Empty, 204 or 404               |
| GET    | `/metrics`                    | Prometheus metrics                          | Plain text                      |
| GET    | `/scouting/:id`               | Raw scouting data from the upstream service | JSON, 200, 404, 502, 503 or 504 |
| POST   | `/scouting/:playerNo/reports` | Queue an LLM scouting report                | JSON, 202                       |
| GET    | `/scouting-reports/:reportId` | Fetch a queued or completed report          | JSON, 200, 400 or 404           |

The scouting endpoints are covered in [Scouting reports](#scouting-reports).

### `GET /players`

```bash
curl "http://localhost:8082/players?nationality=england&sort=-rating&limit=2"
```

```json
{
  "data": [
    {
      "playerNo": 1,
      "name": "Harry Kane",
      "age": 32,
      "rating": 9.1,
      "position": "FW",
      "club": "Bayern Munich",
      "nationality": "England"
    },
    {
      "playerNo": 2,
      "name": "Jude Bellingham",
      "age": 22,
      "rating": 9,
      "position": "MF",
      "club": "Real Madrid",
      "nationality": "England"
    }
  ],
  "total": 5,
  "page": 1,
  "limit": 2
}
```

All query parameters are optional:

| Parameter                | Meaning                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| `name`                   | Case-insensitive partial match, e.g. `name=kane`                                          |
| `position`               | Exact position: `GK`, `DF`, `MF` or `FW`                                                  |
| `club`, `nationality`    | Case-insensitive exact match, e.g. `club=arsenal`                                         |
| `minAge`, `maxAge`       | Inclusive age range                                                                       |
| `minRating`, `maxRating` | Inclusive rating range                                                                    |
| `sort`                   | `playerNo`, `name`, `age` or `rating`; prefix with `-` for descending. Default `playerNo` |
| `page`, `limit`          | Page number (from 1, default 1) and page size (1–100, default 20)                         |

`total` is the number of matching players across all pages, so the last page is `ceil(total / limit)`. Unknown parameters or invalid values return `400 Bad Request`.

More examples:

```bash
# Goalkeepers rated 8.5 or above, best first
curl "http://localhost:8082/players?position=GK&minRating=8.5&sort=-rating"

# Second page of under-25s, 10 per page, youngest first
curl "http://localhost:8082/players?maxAge=24&sort=age&page=2&limit=10"

# Name search
curl "http://localhost:8082/players?name=kane"
```

### `GET /players/:id`

```bash
curl http://localhost:8082/players/1
```

Returns a single player object (same shape as the items in `data` above), `404` if no player has that number, or `400` if the id isn't a whole number.

### `POST /players`

```bash
curl -X POST http://localhost:8082/players \
  -H "Content-Type: application/json" \
  -d '{"name":"Cole Palmer","age":24,"rating":8.7,"position":"MF","club":"Chelsea","nationality":"England"}'
```

Returns `201 Created` with the saved player, including the `playerNo` the database assigned (51 on a freshly seeded database).

### `PATCH /players/:id`

```bash
curl -X PATCH http://localhost:8082/players/51 \
  -H "Content-Type: application/json" \
  -d '{"rating":8.9,"club":"Chelsea FC"}'
```

Send only the fields you want to change. Returns `200` with the full updated player, or `404`.

### `DELETE /players/:id`

```bash
curl -X DELETE http://localhost:8082/players/51
```

Returns `204 No Content`, or `404` if the player doesn't exist.

### Validation rules

Request bodies for `POST` and `PATCH` are checked against these rules. `POST` needs every field. `PATCH` accepts any subset, and checks whatever fields you send.

| Field         | Rule                                                                            |
| ------------- | ------------------------------------------------------------------------------- |
| `name`        | Non-empty string, up to 255 characters                                          |
| `age`         | Whole number from 15 to 50                                                      |
| `rating`      | Number from 0 to 10, at most one decimal place                                  |
| `position`    | One of `GK`, `DF`, `MF`, `FW`                                                   |
| `club`        | Non-empty string, up to 255 characters                                          |
| `nationality` | Non-empty string, up to 255 characters: the national team the player represents |

`playerNo` is assigned by the database. Sending it, or any other field not listed above, is rejected.

### Error responses

Errors go through the exception filter in `src/common/filters/http-exception.filter.ts`, which adds the path and a request ID. Every response has the ID in an `X-Request-ID` header and it's in the logs too, so a failed call can be matched to its log lines. Unexpected errors are logged with the stack trace, but the client just gets `500 Internal server error`. Validation failures list every problem found:

```bash
curl -X POST http://localhost:8082/players -H "Content-Type: application/json" \
  -d '{"name":"Test","age":24,"rating":11,"position":"ST","club":"X","nationality":"Y"}'
```

```json
{
  "message": [
    "rating must not be greater than 10",
    "position must be one of the following values: GK, DF, MF, FW"
  ],
  "error": "Bad Request",
  "statusCode": 400,
  "path": "/players",
  "requestId": "3f2c9a8e-5b1d-4c47-9d0e-2a6f1b7c8e90"
}
```

A missing player:

```json
{
  "statusCode": 404,
  "error": "Not Found",
  "message": "Player 999 not found",
  "path": "/players/999",
  "requestId": "8a1e4d2b-0c3f-4e6a-b7d9-5f2e1c0a9b34"
}
```

## Scouting reports

Reports are built in the background. The request returns a report ID straight away. The slow part (the upstream call and two LLM calls) is done by an SQS consumer that runs inside the same app.

```
POST /scouting/:playerNo/reports
  -> insert scouting_reports row (status "queued")
  -> publish { reportId, playerNo, requestedAt } to SQS
  -> 202 { reportId, status: "queued" }

SqsConsumerService (long-polls the queue)
  -> ScoutingReportService.process(message)
       1. skip if the report is already "completed" (safe to redeliver)
       2. PolicyContextService.retrievePromotionPolicies()  top 5 policy chunks from pgvector
          -> mapped to PolicyContext { id, text, documentId, version, sourceFilename, pageNumber, similarity }
       3. GET http://localhost:4000/scouting/:playerNo      upstream scouting data
       4. LLM: analyseScoutingReport(scouting + policies)    promote / retain / release
       5. LLM: evaluateSeniorPlayer(Premier League evidence) per-90 peer comparison, or null
       6. save the row as "completed" with the results
  -> delete the message from SQS

GET /scouting-reports/:reportId
  -> the stored row
```

### Requesting a report

```bash
curl -X POST http://localhost:8082/scouting/1/reports
```

```json
{ "reportId": "0b6d3c1e-8f2a-4a7b-9c5d-1e2f3a4b5c6d", "status": "queued" }
```

The service doesn't check that the player exists before queuing.

### Fetching a report

```bash
curl http://localhost:8082/scouting-reports/0b6d3c1e-8f2a-4a7b-9c5d-1e2f3a4b5c6d
```

While the consumer is still working on it, `status` is `queued` and `result` is `null`. Once it's done:

```json
{
  "reportId": "0b6d3c1e-8f2a-4a7b-9c5d-1e2f3a4b5c6d",
  "playerNo": 1,
  "status": "completed",
  "result": {
    "scouting": {
      "playerId": 1,
      "potential": 85,
      "report": "Clinical finisher, strong hold-up play."
    },
    "analysis": {
      "summary": "High potential and a strong finisher.",
      "recommendation": "retain",
      "reasons": ["Potential rated 85.", "Report highlights finishing."]
    },
    "seniorEvaluation": {
      "summary": "Harry Kane scored more goals per 90 than the comparison group in 2025/26.",
      "comparisons": [
        {
          "metric": "goalsPer90",
          "observation": "0.82 goals per 90 over 2,610 minutes."
        }
      ],
      "limitations": ["Single season, Premier League only."]
    }
  },
  "requestedAt": "2026-11-18T10:00:00.000Z",
  "completedAt": "2026-11-18T10:00:04.512Z"
}
```

`reportId` must be a UUID (`400` otherwise), and an unknown ID returns `404`. Reports are stored in the `scouting_reports` table (`db/init/03-scouting-reports.sql`), with the whole result in a `jsonb` column.

If processing fails (policy retrieval error, upstream error, LLM error, or an LLM answer that fails validation), the error is logged with the SQS message ID, the report stays `queued`, and the message isn't deleted. SQS makes it visible again after the 60 second visibility timeout and retries it, and after 3 failed receives moves it to the dead-letter queue.

### Upstream scouting data: `GET /scouting/:id`

`ScoutingService` calls an upstream scouting service at `http://localhost:4000/scouting/:playerNo` (currently hard-coded) and expects `{ playerId, potential, report }`. The same call is exposed directly as `GET /scouting/:id`.

The call has an overall deadline of 3 seconds and a 2 second per-attempt timeout. It makes up to 3 attempts, backing off 100 ms then 200 ms, and only retries on `429`, `500`–`504` and connection errors (`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ECONNABORTED`). Failures are mapped to:

| Upstream result               | Response                            |
| ----------------------------- | ----------------------------------- |
| `404`                         | `404 Scouting report not found`     |
| `429` (after retries)         | `503 Scouting service rate limited` |
| Timeout, or deadline exceeded | `504`                               |
| Anything else                 | `502 Scouting service unavailable`  |

For local work there's a mock in `scripts/mock-scouting.cjs` that listens on port 4000. Player `999999` always gets a `503`, which I use to test the retries.

```bash
node scripts/mock-scouting.cjs
```

Its response body (`playerNo`, `rating`, `recommendation`) doesn't yet match the `ScoutingResponse` shape the service expects.

### LLM analysis

Both LLM calls go through the abstract `LlmService` (`src/llm/llm.service.ts`). `LlmModule` picks the implementation from `LLM_PROVIDER`:

| `LLM_PROVIDER`   | Implementation        | Notes                                                                                     |
| ---------------- | --------------------- | ----------------------------------------------------------------------------------------- |
| `fake` (default) | `FakeLlmService`      | Canned answers (`retain`, placeholder evaluation). No network calls and no API key needed |
| `anthropic`      | `AnthropicLlmService` | Calls Claude with `ANTHROPIC_MODEL`, a 20 second timeout and no SDK retries               |

Any other value stops the app at startup.

The Anthropic version passes a JSON schema in `output_config.format`, so Claude has to reply in a fixed shape. I still don't trust the reply. The call fails if `stop_reason` isn't `end_turn` or there's no text, and the JSON goes through a parser before anything is saved.

#### Scouting analysis

`analyseScoutingReport`, max 512 tokens. It's sent `{ scouting, policies }` as JSON (`ScoutingAnalysisInput` in `src/llm/dto/scouting-analysis-input.dto.ts`): the upstream scouting data plus the policy chunks retrieved in step 2. The system prompt tells the model to treat `scouting` as the evidence about the player and apply any policy rules that are relevant. If there are no policies, or none apply, it has to say so in `reasons` and give an evidence-only recommendation rather than make a policy up.

Each entry in `policies` is a `PolicyContext`:

| Field            | Where it comes from                                                   |
| ---------------- | --------------------------------------------------------------------- |
| `id`             | The chunk ID, e.g. `POL-001:1.0:1:0` (document, version, page, chunk) |
| `text`           | The chunk's text                                                      |
| `documentId`     | Policy document ID, e.g. `POL-001`                                    |
| `version`        | Policy document version, e.g. `1.0`                                   |
| `sourceFilename` | The PDF it was read from, e.g. `promotion-policy.pdf`                 |
| `pageNumber`     | Page of the PDF the chunk is on                                       |
| `similarity`     | Cosine similarity to the retrieval query (higher is closer)           |

Everything apart from `id` and `text` is optional in the type, so a hand-written policy still fits. This is how Claude knows which document and page a rule came from. See [Policy context at report time](#policy-context-at-report-time) for how the chunks are picked.

The old `TRAINING_POLICIES` catalogue and word-overlap `rankPolicies` (`src/scouting/training-policy-*.ts`) are no longer used by the report pipeline. They're still in the repo, along with their tests.

It returns:

| Field            | Rule                                  |
| ---------------- | ------------------------------------- |
| `summary`        | String                                |
| `recommendation` | One of `promote`, `retain`, `release` |
| `reasons`        | Array of strings                      |

`parseScoutingAnalysis` (`src/llm/dto/scouting-analysis.dto.ts`) rejects anything else, so an unsupported recommendation fails the report instead of being stored.

#### Senior evaluation

`evaluateSeniorPlayer`, max 1024 tokens. `SeniorScoutingEvaluationService` gets the Premier League 2025/26 totals (season ID 269) for the player and everyone else that season. It works out goals and shots per 90 in `senior-scouting-metrics.ts` (`null` if a player had no minutes) and sends it all to the model, with the player marked `isSubject`.

The prompt tells the model to only compare the player with the others it's been given, and to use minutes to explain sample size. It also has to state the competition, season and limits, and not guess at league ranking, form or club fit. It returns:

| Field         | Rule                                                                             |
| ------------- | -------------------------------------------------------------------------------- |
| `summary`     | Non-blank string                                                                 |
| `comparisons` | At least one `{ metric, observation }`, `metric` is `goalsPer90` or `shotsPer90` |
| `limitations` | At least one non-blank string                                                    |

This is checked by `parseSeniorScoutingEvaluation`. If the player isn't mapped to a Premier League player, or played no minutes that season, the model isn't called and `seniorEvaluation` is saved as `null`.

### Premier League evidence data

The senior evaluation reads two tables that `db/init/` doesn't create, so for now I load them by hand:

| Table                           | Columns used                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| `senior_scouting_season_totals` | `source_season_id`, `source_player_id`, `player_name`, `minutes`, `goals`, `shots` |
| `senior_scouting_player_map`    | `playerno` (our player number), `source_player_id`                                 |

The source data (11footy, 2026-11-10 release) is in `resources/premier-league/` (`player_season_totals.csv`, `seasons.csv` and so on), with player names in `resources/players.csv`. Without these tables, report processing fails at the senior evaluation step.

Once `senior_scouting_season_totals` is loaded, the player map doesn't need doing by hand any more:

```bash
npm run import:senior-players
```

`scripts/import-senior-players.ts` reads the DB settings from `.env`, finds every 2025/26 Premier League player (season 269) that isn't mapped yet, and looks for a player in our `player` table with the same name (ignoring case and spaces either side). If there's exactly one match that isn't already mapped, it inserts the mapping. No match or more than one match gets logged as `Unresolved player: ...` and skipped, so I can sort those out myself. It only ever adds rows for unmapped players, so it's safe to run again. It prints a summary of how many were mapped and how many were left unresolved at the end. Expect a lot unresolved, as most Premier League players aren't in our 50.

## Policy documents and embeddings

The idea is that a scouting recommendation should follow the club's written policy, and that policy lives in documents, not in a hard-coded array. So instead of matching words, the report pipeline finds the bits of the policy documents that are about promotion and gives Claude those.

The flow:

```
Loading policy documents (offline, scripts/test-document-retrieval.ts for now):
  promotion-policy.pdf
    -> DocumentIngestionService.ingest()       text per page, plus documentId, version, filename
    -> DocumentChunkingService.chunk()         overlapping chunks of words, each with a stable ID
    -> DocumentEmbeddingService.embedChunks()  a 1024-number vector for each chunk
    -> DocumentPersistenceService.saveChunks() upsert into document_chunks (pgvector)

At report time (ScoutingReportService.process, step 2):
  PolicyContextService.retrievePromotionPolicies()
    -> DocumentRetrievalService.retrieve(promotion query, 5)
         embed the query as 'query'  ->  nearest chunks by cosine distance in Postgres
    -> RetrievedDocumentChunk[]  ->  mapped to PolicyContext[]
    -> passed to analyseScoutingReport as `policies`
```

`DocumentsModule` is imported by `ScoutingModule`, so retrieval runs as part of the app. Ingestion isn't exposed through the API yet: the chunks have to be loaded with the script first (see [Loading policies](#loading-policies)).

### Why embeddings

An embedding turns a bit of text into a long list of numbers, where text with a similar meaning ends up with similar numbers. Compare two with cosine similarity (`src/embeddings/cosine-similarity.ts`) and you get a score of how close they are in meaning, not just in wording.

That was the problem with the old `rankPolicies`. "What are the requirements for player promotion?" and "Academy players must demonstrate sufficient technical ability before progressing to the senior squad" share almost no words, but they're about the same thing. Word overlap misses it, embeddings don't. `scripts/test-embeddings.ts` is the check I used for this. It embeds that question, that policy sentence, and something irrelevant about the stadium car park, then prints both similarity scores. The policy sentence should score clearly higher than the car park one:

```bash
npx tsx --env-file=.env scripts/test-embeddings.ts
```

It calls Voyage for real, so it needs `VOYAGE_API_KEY`.

### Ingestion

`DocumentIngestionService.ingest(filePath, documentId, version)` reads a PDF with `pdf-parse` and returns the text for each page along with the document ID, version, filename and when it was ingested. If no page has any text (e.g. a scanned PDF), it throws rather than return an empty document. The only real document so far is `documents/policies/promotion-policy.pdf`.

### Chunking

`DocumentChunkingService.chunk(document, { chunkSize, overlap })` splits each page into chunks of words. The default is 150 words with a 25 word overlap, so a sentence that falls on a boundary is still whole in one of the chunks. Chunks never cross a page, so every chunk can point back to a single page.

Each chunk gets an ID of `documentId:version:pageNumber:chunkIndex`, e.g. `POL-001:1.0:1:0`. It's the same every time for the same document and version, so re-ingesting the same file gives the same IDs, and a new version of a policy gets new ones. The ID is the primary key in `document_chunks`, so loading the same document again updates rows rather than duplicating them. It's also passed to Claude as the policy `id`, so a recommendation can say which document and page it got a rule from.

`chunkSize` has to be a positive whole number and `overlap` has to be smaller than it, otherwise it throws. Empty pages give no chunks.

### Embedding

All embedding goes through the abstract `EmbeddingService` (`src/embeddings/embedding.service.ts`), the same way the LLM calls go through `LlmService`. `EmbeddingModule` picks the implementation from `EMBEDDING_PROVIDER`:

| `EMBEDDING_PROVIDER` | Implementation           | Notes                                                                                 |
| -------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `fake` (default)     | `FakeEmbeddingService`   | 4 numbers worked out from the character codes. No network calls. Only good for tests  |
| `voyage`             | `VoyageEmbeddingService` | Calls Voyage's `/v1/embeddings` with `VOYAGE_EMBEDDING_MODEL` and a 20 second timeout |

Any other value stops it at startup.

The Voyage version asks for 1024 dimensions and turns truncation off, so text that's too long fails instead of being quietly cut short. It checks what comes back is exactly 1024 finite numbers before returning it, and refuses to embed blank text.

`embed(text, inputType)` takes `'document'` or `'query'`. Voyage embeds the two slightly differently so a short question lines up better with the longer passages it should match. Chunks are embedded as `document`, and the search at report time uses `query`.

`DocumentEmbeddingService.embedChunks()` embeds chunks one at a time and returns them with the vector and the model name attached. The model name is kept because vectors from different models can't be compared, so if I change model everything needs re-embedding.

### Storage (pgvector)

Chunks are stored in the `document_chunks` table, created by `db/init/04-document-chunks.sql`. That script also runs `CREATE EXTENSION vector`, which is why both Compose files now use the `pgvector/pgvector:pg17` image instead of plain `postgres:17`.

| Column                                                                             | Notes                                                   |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `chunk_id`                                                                         | Primary key, `documentId:version:pageNumber:chunkIndex` |
| `document_id`, `document_version`, `source_filename`, `page_number`, `chunk_index` | Where the chunk came from                               |
| `text`                                                                             | The chunk's text                                        |
| `embedding_model`                                                                  | Model that produced the vector, e.g. `voyage-4-lite`    |
| `embedding`                                                                        | `VECTOR(1024)`                                          |
| `created_at`                                                                       | Defaults to `NOW()`                                     |

`DocumentPersistenceService.saveChunks()` inserts every chunk in one transaction. On a `chunk_id` clash it updates `text`, `embedding_model` and `embedding`, so re-running it is safe.

### Retrieval

`DocumentRetrievalService.retrieve(query, limit = 5)` embeds the query as `'query'`, then asks Postgres for the nearest chunks using pgvector's cosine distance operator (`<=>`). It only looks at chunks made with the same embedding model as the current `EmbeddingService`, because vectors from different models can't be compared. Each result is a `RetrievedDocumentChunk` with the chunk's metadata and text plus `similarity` (`1 - cosine distance`, so higher is closer), best first.

A blank query or a `limit` outside 1–100 throws before anything is embedded. There's no vector index yet, so it's a full scan of the matching rows, which is fine at this size.

### Policy context at report time

`PolicyContextService` (`src/scouting/policy-context.service.ts`) is the bit of the scouting module that knows what to ask the documents for. It has one method:

```ts
retrievePromotionPolicies(): Promise<RetrievedDocumentChunk[]>
```

It calls `DocumentRetrievalService.retrieve()` with a fixed query, `"Academy player promotion requirements, assessment criteria, evidence and approval process"`, and a limit of 5, and returns whatever comes back. Keeping this in its own service means `ScoutingReportService` doesn't know anything about embeddings or SQL, and the query can change (for example, to be built from the player's scouting data) without touching the pipeline.

`ScoutingReportService` calls it after the "already completed" check, so redelivered messages for finished reports don't cost an embedding call. It then maps each chunk to a `PolicyContext` (`chunkId` becomes `id`, `chunkIndex` is dropped, the rest is copied across) and passes the list to `analyseScoutingReport`.

What happens at the edges:

- **No chunks loaded** (or none for the current embedding model): the list is empty, Claude is given no policies, and the prompt makes it give an evidence-only recommendation and say so in `reasons`. The report still completes.
- **Retrieval fails** (Voyage error, database error): the error goes up through `process()`, so the report stays `queued` and SQS retries it like any other failure.
- **`EMBEDDING_PROVIDER=fake`**: the fake model is `fake-v1`, so unless chunks were stored with the fake too, nothing matches and Claude gets no policies.

### Loading policies

There's no API endpoint or npm script for ingestion yet. `scripts/test-document-retrieval.ts` does the whole thing end to end against the database in `.env`: ingests `documents/policies/promotion-policy.pdf` as `POL-001` version `1.0`, chunks it (50 words, 10 overlap), embeds the chunks with Voyage, saves them, then runs a sample search and prints the results.

```bash
npx tsx --env-file=.env scripts/test-document-retrieval.ts
```

It needs `VOYAGE_API_KEY` and a running database with `04-document-chunks.sql` applied. Note it uses a smaller chunk size than the service's default (150/25). Run it once before requesting reports if you want Claude to see the policy.

### Not finished yet

- A proper way to load documents: an endpoint or npm script, instead of the test script.
- A query built from the player's scouting data, instead of the fixed promotion query.
- Saving which policy chunks were used into the report's `result`, so the stored report can show where a rule came from. At the moment they're only sent to Claude.
- `src/llm/evals/scouting-recommendation.spec.ts` is the start of some evals for the analysis step. Each case has an expected recommendation, e.g. a player with no senior match evidence should get `retain`, not `promote`. For now it checks hard-coded answers and doesn't call the model. Now that the policy comes from the documents, these are how I'll check it's actually being followed.
- Removing the unused `training-policy-*` files.

## Transfer analysis

`POST /football/transfer-analyses` queues an analysis of one club. The worker runs it in three phases within a single deadline (210 s, inside the 4 minute lease):

1. **Club analysis (LLM).** An agent with the player, squad and tactical tools works out how the club plays and which positions it needs. It has no candidate search, isn't told the recruitment leagues or policy, and can't name players. Every piece of evidence it cites is checked against what its tools returned.
2. **Candidate selection (application).** For each supported need, players are found, scored, assessed and ranked by fixed rules. The LLM never sees the pool.
3. **Explanation (LLM, optional).** One call with no tools gets only the final list and its verified facts. Its text is used only if the player IDs, order, fact references and figures all check out. Otherwise, or with `TRANSFER_ANALYSIS_NARRATIVE=false`, the application writes the text itself; the list is the same either way. `recruitment.narrative` says which one it was. The checks can't prove that a sentence means what its evidence says.

### The candidate pool

Each role takes up to `TRANSFER_ANALYSIS_POOL_LIMIT` players (50 by default and at most). The first search is ordered by minutes played. Only if more players are eligible than fit, up to two more searches order them by the metrics that matter most in the role's scoring profile, and the lists are merged in turn. All searches of an analysis must have read the same data, or it fails and is retried.

**A truncated pool isn't a global top list**: a higher-scoring player may be outside it. `recruitment.roles` reports eligible and pooled players and `truncated` for each role, `recruitment.pool` counts who was unscorable, excluded or ranked, and a truncated pool adds a `candidate_pool_truncated` limitation.

A pooled player is scored for every requested role they started in, and listed once, for the role with the highest score. Scores aren't calibrated between positions or leagues, so a list across roles is a rough comparison.

### Ranking policy

`recruitment_priority_tiers` 1.2.0 (`recruitment-ranking.policy.ts`) first leaves out [the recruiting club's own players](#where-a-player-is-now), then orders the others by tier:

| Tier                         | Who                                                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no_identified_barrier`      | Nothing against them in the evidence and, if there's a maximum fee, an estimate within it                                                                                                    |
| `needs_review`               | The fee is unknown or overlaps the maximum, one of several possible last clubs is excluded, or records conflict                                                                              |
| `documented_adverse_signals` | A material sporting step down, a rivalry, a recent transfer, a materially lower reputation, reported unavailability, or (advisory mode) a fee estimate above the maximum |

Within a tier the order is ranking score, suitability score, evidence confidence, minutes, then player ID. The ranking score is the suitability score plus the adjustment of the club's [recruitment profile](#club-recruitment-profiles); without one the two are the same. It's an uncalibrated heuristic. It never changes the suitability score, so a player can rank below someone with a lower one, and `ranking.reasons` says why. Missing evidence is never an adverse signal, and "no identified barrier" doesn't mean a transfer is feasible.

The list is never padded. If it's short, `shortfall.causes` keeps policy exclusions apart from missing football evidence.

Results stored under 1.0.0 (no recruitment profiles) and 1.1.0 (the older transfer rules) stay valid and are still checked against their own rules.

### Club recruitment profiles

A profile says which player ages a club is *assumed* to prefer. **It's something you configure, not a verified strategy of the club**, and none is included. Point `RECRUITMENT_PROFILES_FILE` at a JSON file like this (the values show the format only):

```json
{
  "formatVersion": 1,
  "profiles": [
    {
      "profileId": "example-profile",
      "version": "1",
      "clubId": "<club id>",
      "name": "Example profile",
      "enabled": true,
      "agePreference": {
        "preferredMinAge": 20,
        "preferredMaxAge": 24,
        "strength": 0.5,
        "rationale": "resale_proxy"
      }
    }
  ]
}
```

- `strength` (0.1–1) sets the limit: at 1 it's 5 points on the 0–100 suitability scale, at 0.5 it's 2.5. A player in the preferred range gets the full limit added. Each year outside takes half of it off, so two years outside is neutral and four or more is the full deduction.
- The points only change the order **within a tier**. The suitability score, tiers and exclusions stay as they are, and nobody is left out for their age.
- An unknown age gets no adjustment. That still puts the player behind an equal one of a preferred age, and ahead of one well outside the range.
- `rationale` (`resale_proxy`, `experience` or `not_stated`) changes the wording, not the points. Age is only ever a proxy for resale potential: no future price, fee or probability is estimated.
- A club without a profile, or with `"enabled": false`, is ranked exactly as before.

Each recommendation has a `recruitmentPreference` block with the profile as it was configured, the age and its evidence, and the adjustment with its reason. The LLM gets the same facts to explain and can't change them. The file is read at startup, and the app won't start if it's invalid. A club ID that doesn't exist isn't reported: that profile just never applies. Like the tiers, the 5 points and the two years are uncalibrated heuristics.

### Search performance

Measured on the local database (6 leagues, 209 matches, 2,319 players):

| Search                                    | Time per search |
| ----------------------------------------- | --------------- |
| One position, one league                  | about 0.5 s     |
| One position, all leagues                 | 1.1–1.6 s       |
| No position, all leagues                  | about 6 s       |
| Selection for 2 roles, all leagues        | 4.8 s           |
| Selection for 10 roles, all leagues       | 18.4 s          |

Almost all of it is aggregating every metric of every player in scope, in memory; the number of players returned makes no difference. The selection always searches by position, runs at most three searches per role, three at a time, and has 60 s reserved for it and the explanation, so it needs no optimisation at this size. Searches without a position, more leagues or full seasons do: aggregate only the metrics a search uses, or store aggregates per player and season when matches are ingested. Do that before raising the limits or adding paging.

## Transfer feasibility

`POST /football/transfer-analyses` accepts an optional `recruitmentPolicy`:

```json
{
  "clubId": "<club id>",
  "season": "2026/2027",
  "recommendationCount": 3,
  "recruitmentPolicy": {
    "maxFeePerPlayerGbp": 20000000,
    "excludedSellingClubIds": ["<club id>"],
    "budgetEnforcement": "advisory"
  }
}
```

- The policy is a scenario you set, not a verified club budget. `maxFeePerPlayerGbp` applies to each player on its own; it's not a total transfer budget, and fees are never added up.
- Each recommendation gets a `feasibility` block with the policy check, the fee comparison and separate signals for rivalry, recent transfers, availability, reputation and sporting level. Application rules calculate it, not the LLM, and there's no overall score or probability.
- **Excluded clubs always apply.** A player last observed at one is left out. IDs that aren't in the local data are rejected with a 400.
- **`budgetEnforcement` is `advisory` by default**: nobody is left out over a fee, but an estimate above the maximum ranks them in the last tier. `strict` needs a maximum, and leaves out only players whose current estimates all agree and lie wholly above it. Unknown, overlapping, stale and conflicting estimates never exclude anyone.
- Missing, stale and future-dated evidence is `unknown`: never zero, and never a "no".

#### Where a player is now

Completed transfers can say where a player is since their last observed match (`transfer-sequence.ts`):

- **Already at the recruiting club: left out.** This applies when their latest documented transfer ends there, whether it's permanent, a loan or a return from loan. An appearance for another club on a **later day** contradicts it, and the player stays in. Only appearances in the requested season are checked, so when you analyse a past season, a later season's matches don't count. They're counted in `recruitment.pool.excludedAlreadyAtClub`, and a short list gets the cause `already_at_club`.
- **Lent out by the recruiting club: left out.** This applies when their latest transfer is recorded as a loan from the recruiting club to another one, and all of this holds:
  - The loan was made since the last 1 July. The evidence has no end date for a loan, so an older one may have ended or become a purchase. Even a current one is only inferred to be running, and the report says so.
  - The player was last observed before the loan, or at the borrowing club alone. Only the most recent appearance is checked, and only in the requested season.
  - The club is documented to have signed them. Looking past its loans, and returns from them or from a departure whose type isn't stated, their latest transfer brought them to the club and wasn't a loan. A move whose type isn't stated counts, as API-Football gives most signings a fee or "N/A" instead of a type.
  - Nothing held puts that in doubt: no source ends in a loan to the club or a departure from it, no transfer lacks a usable date, and there are fewer than 10 transfers, so none was cut from the report. Transfers to clubs that couldn't be identified count here too.

  Anything else keeps the player in, so some of the club's own players can still be recommended: academy players without a recorded signing, for example, or anyone lent earlier to an unmapped club. They're counted in `recruitment.pool.excludedOnLoanFromClub`, and a short list gets the cause `on_loan_from_club`.
- **A transfer on the day of the last observed match counts as later than the match.** Transfers have a date but no time, and playing for the old club earlier that day is consistent with moving. This also holds for excluded selling clubs.
- **A return from loan isn't a signing.** It shows where the player is, with the status `loan_return`, and doesn't change the tier. If the same club also signed the player within the window, that signing still counts as a recent transfer. A move whose type isn't stated counts as a signing, unless it could be the same return under another date: from another source, within 30 days, not from a club known to differ, and with no departure documented in between.
- **Several transfers on one day** are followed only if one source's clubs give a single order: B to A and A to C ends at C. A missing origin, a gap, a fork, a club visited twice or sources that end at different clubs leave the destination open. That's `conflicting` within the window and `older_transfer` after it, and it never leaves anyone out.

### Recruitment evidence

**No evidence is included.** PitchAPI has no fees, rivalries, reputations, completed transfers, availability or dates of birth, so all of these are `unknown` until you record some. Dates of birth and completed transfers can also be [ingested from API-Football](#api-football-evidence); the rest has to be entered. Enter only facts you can attribute: every record needs a `source`, a checkable `reference` and an `asOfDate`. Point `RECRUITMENT_EVIDENCE_FILE` at a JSON file like this (the values show the format only):

```json
{
  "formatVersion": 1,
  "feeEstimates": [
    {
      "recordId": "fee-1",
      "source": "<publisher>",
      "reference": "<URL or citation>",
      "asOfDate": "2026-11-01",
      "playerId": "<player id>",
      "basis": "estimated_transfer_fee",
      "minGbp": 10000000,
      "maxGbp": 15000000
    }
  ],
  "rivalries": [],
  "reputationMethodologies": [],
  "reputationAssessments": [],
  "completedTransfers": [],
  "availabilityReports": [],
  "datesOfBirth": [
    {
      "recordId": "dob-1",
      "source": "<publisher>",
      "reference": "<URL or citation>",
      "asOfDate": "2026-11-01",
      "playerId": "<player id>",
      "dateOfBirth": "YYYY-MM-DD"
    }
  ]
}
```

`datesOfBirth` can be left out, so older files still load. The age is counted in completed years on the day of the assessment (UTC); somebody born on 29 February turns a year older on 1 March in other years. A source's newer record replaces its own older one, but if two sources give different dates the age is `unknown`, even if both would give the same age.

The other records are described in `recruitment-evidence.types.ts`. In the file, a reputation score names its methodology by `methodologyId` and `methodologyVersion`, and only scores with the same methodology are compared. Don't enter a market valuation as a fee estimate: it's a different figure. The file is read at startup, and the app won't start if it's invalid. To add a provider, add its `RecruitmentEvidenceSource` to the `CombinedRecruitmentEvidenceSource` in `TransferAnalysisModule`.

#### What PitchAPI can and can't provide

Checked in December 2026 against its [OpenAPI file](https://pitchapi.dev/openapi.json), its [docs](https://pitchapi.dev/llms-full.txt) and the match data stored here, without calling the API:

- **Dates of birth: no.** `GET /players/{id}` returns names, shirt number, position, country code and image. No endpoint has a date of birth or an age.
- **Transfers: no.** Its [site](https://pitchapi.dev/football-data-api) says it has none. A player appearing for another club isn't proof of a transfer or its date, so none is inferred.

[API-Football](#api-football-evidence) fills both, for the players you map. Track what share of pooled players has a usable date of birth: when only some do, a profile partly rewards being documented.

`db/recruitment-evidence/rivalries.json` is an optional starting point, off by default. It holds one rivalry, Arsenal and Tottenham, from [Arsenal.com](https://www.arsenal.com/feature/20.-spurs-beaten-on-their-first-visit-abRgL0w1Vifg). Its `asOfDate` is the date shown above the article's headline. Manchester City and Manchester United aren't in it, because the date of [the source](https://www.mancity.com/news/mens/psychology-manchester-derby-63851900) couldn't be verified. Without `RECRUITMENT_EVIDENCE_FILE` every rivalry is unknown.

The age limits and the 0.3 points per game that counts as a material sporting step down are heuristics, not calibrated. They're explained in `transfer-feasibility.thresholds.ts`, can be overridden through the `TRANSFER_FEASIBILITY_THRESHOLDS` provider, and are reported in every assessment.

### API-Football evidence

[API-Football](https://www.api-football.com/documentation-v3) is an optional second provider, for dates of birth, transfer histories, player photos and club badges. PitchAPI stays the source of all match data, and its IDs stay the application's IDs. Three commands talk to API-Football; the running service never does. An analysis reads only what's already in the database, and works the same without a key, without any data and without the migration.

#### Setting it up

1. Apply the migration. A new database gets it by itself; an existing one needs it once (re-running it is safe):

   ```bash
   docker exec -i nestjs-playground-postgres psql -U appuser -d players -v ON_ERROR_STOP=1 < db/init/13-api-football-evidence.sql
   ```

   PowerShell has no `<`, so there: `Get-Content -Raw db/init/13-api-football-evidence.sql | docker exec -i nestjs-playground-postgres psql -U appuser -d players -v ON_ERROR_STOP=1`

   Then apply `db/init/14-identity-mapping-reviews.sql` the same way. Without it, approving and rejecting mappings is refused, because the decision couldn't be logged. It copies the latest decision on each mapping into the log, and can be applied again safely.

2. Put your key in `.env` as `API_FOOTBALL_API_KEY`. Only these commands read it. Never give it to a frontend.
3. `npm run build`, as the commands run from `dist/`.

| Variable                           | Default                              | Purpose                                                                  |
| ---------------------------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| `API_FOOTBALL_API_KEY`             |                                      | Needed only to send requests, not for dry runs or reviewing mappings     |
| `API_FOOTBALL_DAILY_REQUEST_LIMIT` | `100`                                | Requests in any 24 hours, from 1 to 100                                  |
| `API_FOOTBALL_MIN_INTERVAL_MS`     | `6500`                               | Pause between requests, to stay under a limit of ten a minute            |
| `API_FOOTBALL_TIMEOUT_MS`          | `10000`                              | Timeout of one attempt                                                   |
| `API_FOOTBALL_BASE_URL`            | `https://v3.football.api-sports.io`  | Must be https                                                            |

Every attempt, retries included, is recorded in `football_provider_requests` before it's sent, and the budget is counted from there. So it holds across restarts, repeated commands and commands running at the same time. It's a sliding 24 hours because I couldn't confirm when API-Football resets its own quota. To allow more than 100, change `MAX_API_FOOTBALL_DAILY_REQUEST_LIMIT` in `api-football.limits.ts`.

#### A pilot with five players

```bash
# 1. Find the club. Costs 1 request
npm run map:api-football -- suggest-clubs --club <club id>

# 2. Check the suggestion, then approve it. No request
npm run map:api-football -- approve --type club --id <club id> --provider-id <n> --reviewed-by "<your name>"

# 3. Find its players in the current squad. Costs 1 request
npm run map:api-football -- suggest-players --club <club id>

# 4. Approve five of them, one at a time. No request
npm run map:api-football -- approve --type player --id <player id> --provider-id <n> --reviewed-by "<your name>"

# 5. See the plan, then ingest. Costs 10 requests, or a few more if some need a retry
npm run ingest:api-football -- --limit 5 --max-requests 15 --dry-run
npm run ingest:api-football -- --limit 5 --max-requests 15
```

Without `--player`, step 5 takes the approved players who were ingested longest ago. Players ingested in the last 24 hours are skipped; `--min-age-hours 0` includes them. A dry run sends no request and writes nothing, so it can't tell you what the provider would answer. `--help` on either command lists every option.

In PowerShell, npm may swallow the `--`. If options don't arrive, run the file directly, e.g. `node dist/football/api-football/ingestion/api-football-ingestion.cli.js --limit 5 --dry-run`.

#### Inspecting a whole club

`inspect:api-football` reads what API-Football lists for one club with an approved mapping: its transfers (`/transfers?team=`) and its players in a season (`/players?team=&season=`). It prints counts and a few samples. It stores no evidence and changes no mapping; it only records its requests in the ledger.

```bash
npm run inspect:api-football -- --club <club id> --season 2025 --max-requests 6 --dry-run
npm run inspect:api-football -- --club <club id> --season 2025 --max-requests 6
```

- It sends `--max-requests` requests at most, retries included: 6 unless you say otherwise, and never more than 10. A dry run sends none.
- `--squad` (without `--season`) reads the current squad instead (`/players/squads?team=`) and compares it with the players whose latest ingested lineup was for the club, by the rules `suggest-players` uses. It sends one request, never retries it, and saves no candidates. A squad gives ages, but no dates of birth are documented for it.
- `--profiles` (with `--season`) reads only the season's players, and sends 3 requests at most, retries included. It reports the paging of each page and every player's ID, date of birth and photo URL, and looks up the approved player mappings by ID. Unlike the other modes it keeps the pages it read if it's cut short: `allPagesRead` is then `false`, and an approved player who wasn't seen is `unknown`, not absent. It's `null`, with the same effect, if the provider gave no page count or not the same one on every page.
- `--provider-player <n>` also shows everything listed for one player, by API-Football ID.
- Transfers usually take one request, and players one for every 20. A listing of more than 5 pages is refused after its first request. One that's cut short gives an error, never a partial result.
- **A team's transfers aren't a player's history.** The documentation doesn't say whether they include moves between other clubs. `notInvolvingClub` counts those that do, but even then nothing shows that a history is complete. Ingestion still asks for each player.
- API-Football says its free plan only gives the first 3 pages of a listing, so a larger one may fail there.

#### Approving mappings

Nothing is ever approved automatically. A mapping is one of:

- `suggested`: a single candidate, backed by more than its name. For a club, that's the same name and the country of a league it plays in. For a player, it's being in the squad of their approved club or, with `--search-profiles`, a transfer from or to it.
- `ambiguous`: several candidates, or only a name. It stays unresolved until somebody decides. Approving one needs a `--note` saying what it rests on.
- `approved`: the only status that's used. The reviewer and time are recorded, and an ID can be approved for only one counterpart.
- `rejected`: never suggested again. Rejecting an approved mapping revokes it, and its evidence stops being used at once.

Squads list players as "B. Saka", so compare the `evidence` of a suggestion (shirt numbers, for one) before approving it. `npm run map:api-football -- list --type player --status ambiguous` shows what's waiting. If nothing was found, look the ID up yourself and approve it with a note.

#### Reviewing a club's players together

`review` and `approve-batch` do the same for several players at once. Neither sends a request.

```bash
# 1. Write the club's suggested and ambiguous player mappings to a new file
npm run map:api-football -- review --club <club id> --out review.json

# 2. In the file, set "decision" to "approve" for each mapping you checked.
#    Where "noteRequired" is true, say in "note" what the approval rests on

# 3. Check the selection, then approve it
npm run map:api-football -- approve-batch --file review.json --reviewed-by "<your name>" --dry-run
npm run map:api-football -- approve-batch --file review.json --reviewed-by "<your name>"
```

- Each mapping shows both names, both IDs, both shirt numbers, the matching evidence and any mapping that competes for the same player or the same API-Football player. `updatedAt` says when it was last suggested or changed, as a squad it was found in may be out of date. The club's own mappings are shown too, but are approved with `approve`.
- `blockedBy` lists the approved mappings that rule this one out. Unless it's empty, approving this one is refused, even with a note, until those are rejected.
- Every `decision` starts as `null`, and a file where nothing is marked is refused. There's no option to approve them all.
- The rules are those of `approve`. That includes a new one: a suggested player needs a note if the club mapping it was found through is no longer approved (`clubMappingApproved` is `false`), or if the suggestion is older than this check. Suggest the players again to renew it. A batch also refuses a player or API-Football ID that's selected twice, and **a mapping that changed since the report**, including one rejected in the meantime: create a new report and look again. Leave `reviewToken` as it is, as that's what this check uses.
- It's all or nothing: if one mapping is refused, none is approved, `results` says why, and the exit code is 1.
- Running it again changes nothing. What's approved already is reported as `already_approved`, with its first reviewer and time kept. `approve` and `reject` now do the same when repeated.
- `review` never overwrites a file, as it may hold your decisions.
- `totals` counts the players **with** an approved mapping (`approved`) apart from those **without** one (`withoutApprovedMapping`), for the club and for all stored players.

Every approval and rejection is added to `football_identity_mapping_reviews`, with the reviewer, time, note, previous status and evidence. Decisions made in one batch share a `batch_id`. The application never changes or deletes these rows, so a later decision doesn't hide an earlier one:

```sql
SELECT reviewed_at, decision, previous_status, provider_entity_id, reviewed_by, review_note, batch_id
FROM football_identity_mapping_reviews
WHERE entity_type = 'player' AND canonical_id = '<player id>'
ORDER BY review_id;
```

#### What's stored, and how it's used

- Every record has exactly one outcome in the summary: `imported`, `updated`, `skipped` (unchanged or nothing usable), `ambiguous` (kept for review, not used as it stands) or `failed`. `issues` gives the reasons. The exit code is 1 if a player failed or the run stopped early.
- **Evidence is stored under API-Football's IDs** and translated through approved mappings when it's read. Approving a club later makes its stored transfers usable without another request.
- **Transfers need an approved destination club.** If a player's latest transfer goes to an unmapped club, none of their API-Football transfers are used, because an older one would pass for the latest and hide a recent signing. Transfers in the JSON file are still quoted. Unless one of those is later, they don't show where the player is now, so nobody is left out as already at the club or lent out by it. An earlier transfer to an unmapped club is left out by itself. Whatever is left out is listed in `recentTransfer.withheldTransfers`, and can still put in doubt [who owns the player](#where-a-player-is-now). The reason is `later_transfer_unidentified`, and the status is `conflicting` if the latest file transfer is recent, otherwise `unknown`.
- **Only a loan and a return from loan have a type.** "Loan" is stored as `loan`. "Back from Loan" is stored as `not_stated` with its original text, and becomes `loan_return` when it's read, so transfers ingested earlier need no change. "Free", "N/A" and a fee are `not_stated`. The original text is kept, but a fee is never read as a figure, let alone a valuation.
- Transfers without a real date, or dated in the future, are stored but not used as evidence. One without a date is listed in `withheldTransfers`, and puts in doubt who owns the player.
- If API-Football changes a date of birth, both are kept and the newer one counts. A transfer it no longer lists is marked as withdrawn, but only after every page was read. If the page count changes between pages, the retrieval fails: the player's stored transfers stay as they are, and the next run tries again.
- **Neither source outranks the other.** If the JSON file and API-Football give different dates of birth, the age is `unknown`. If they give different destinations for the latest date, it's `conflicting` within the recent-transfer window. The report quotes both.
- Photo and badge URLs are in `football_provider_images`, apart from the evidence, and no API serves them yet. Check the image rights before you show them.

## Running the service

| Command              | What it does                                   |
| -------------------- | ---------------------------------------------- |
| `npm run start:dev`  | Run with auto-restart on file changes          |
| `npm run start`      | Run once, no watch                             |
| `npm run build`      | Compile to `dist/`                             |
| `npm run start:prod` | Run the compiled build (`npm run build` first) |

Stop the service with `Ctrl+C`.

## Configuration

All settings are environment variables, loaded with [`@nestjs/config`](https://docs.nestjs.com/techniques/configuration) and validated at startup (`src/config/env.validation.ts`). If a required variable is missing or invalid, the app refuses to start and names the variable.

| Variable                 | Required                         | Default                 | Purpose                                                                           |
| ------------------------ | -------------------------------- | ----------------------- | --------------------------------------------------------------------------------- |
| `PORT`                   | no                               | `8082`                  | HTTP port                                                                         |
| `DB_HOST`                | yes                              |                         | Postgres host                                                                     |
| `DB_PORT`                | no                               | `5432`                  | Postgres port                                                                     |
| `DB_NAME`                | yes                              |                         | Database name                                                                     |
| `DB_USER`                | yes                              |                         | Database user                                                                     |
| `DB_PASSWORD`            | yes                              |                         | Database password                                                                 |
| `CORS_ORIGIN`            | no                               | `http://localhost:5173` | Origin allowed to call the API from a browser                                     |
| `AWS_REGION`             | yes                              |                         | Region of the scouting SQS queue (`eu-west-2`)                                    |
| `SCOUTING_QUEUE_URL`     | yes                              |                         | URL of the scouting queue (`terraform output scouting_queue_url` in `infra/sqs/`) |
| `LLM_PROVIDER`           | no                               | `fake`                  | `fake` or `anthropic`                                                             |
| `ANTHROPIC_API_KEY`      | when `LLM_PROVIDER=anthropic`    |                         | Anthropic API key                                                                 |
| `ANTHROPIC_MODEL`        | when `LLM_PROVIDER=anthropic`    |                         | Claude model ID, e.g. `claude-sonnet-5-5`                                         |
| `TRANSFER_ANALYSIS_STRUCTURED_OUTPUT` | no                  | `true`                  | Constrain the transfer analysis draft to its JSON Schema (Anthropic structured outputs); `false` turns it off |
| `TRANSFER_ANALYSIS_POOL_LIMIT` | no                         | `50`                    | Most players considered for each recruitment role, 1–50, see [Transfer analysis](#transfer-analysis) |
| `TRANSFER_ANALYSIS_NARRATIVE` | no                          | `true`                  | Let the LLM explain the finished list; `false` uses the application's own text |
| `RECRUITMENT_EVIDENCE_FILE` | no                            |                         | JSON file of sourced recruitment evidence, see [Transfer feasibility](#transfer-feasibility); without it that evidence is reported as unknown |
| `RECRUITMENT_PROFILES_FILE` | no                            |                         | JSON file of configured club recruitment profiles, see [Club recruitment profiles](#club-recruitment-profiles); without it no preference is applied |
| `API_FOOTBALL_*`         | no                               |                         | Only for the API-Football commands, see [API-Football evidence](#api-football-evidence) |
| `EMBEDDING_PROVIDER`     | no                               | `fake`                  | `fake` or `voyage`                                                                |
| `VOYAGE_API_KEY`         | when `EMBEDDING_PROVIDER=voyage` |                         | Voyage AI API key                                                                 |
| `VOYAGE_EMBEDDING_MODEL` | when `EMBEDDING_PROVIDER=voyage` |                         | Voyage model, e.g. `voyage-4-lite`                                                |

Only the first seven, and `TRANSFER_ANALYSIS_STRUCTURED_OUTPUT`, are in the Joi schema so far. The SQS, LLM and embedding ones are read with `getOrThrow`, so the app still won't start without them, but the error is less helpful. `.env.example` sets `LLM_PROVIDER=anthropic` and `EMBEDDING_PROVIDER=voyage`, so change those to `fake` if you don't have the keys. The embedding settings are now read at startup, since `ScoutingModule` pulls in `DocumentsModule` and `EmbeddingModule`. AWS credentials are picked up the usual way (environment variables, `~/.aws`, or an instance role).

**Local development:** copy `.env.example` to `.env`. Its values match `docker-compose.yml`. `.env` is gitignored, and anything set in the real environment overrides it.

**Deployed environments:** don't ship a `.env` file. Have the platform inject the variables (for example a Kubernetes ConfigMap/Secret, or App Service settings), with `DB_PASSWORD` coming from a secret store. Every environment runs the same build; only the variables change.

Database settings are grouped into a typed `database` namespace (`src/config/database.config.ts`), which `app.module.ts` injects into TypeORM.

## Database

`docker-compose.yml` runs Postgres 17 with pgvector (`pgvector/pgvector:pg17`) in a container named `nestjs-playground-postgres`, exposed on host port **5433** (5432 is left free for other local Postgres instances). Data is kept in the `postgres-data` volume between restarts.

On first start, Postgres runs the scripts in `db/init/` in order:

- `01-schema.sql` creates the `player` table (a Postgres port of `springbootplay`'s `V1__initial_schema.sql`)
- `02-seed-players.sql` inserts the 50 base players (copied from `springbootplay`'s `V2__seed_world_cup_players.sql`)
- `03-scouting-reports.sql` creates the `scouting_reports` table (column names are quoted camelCase to match the entity)
- `04-document-chunks.sql` enables the `vector` extension and creates the `document_chunks` table for policy embeddings
- `13-api-football-evidence.sql` creates the identity mapping, evidence, image and request tables for [API-Football](#api-football-evidence)
- `14-identity-mapping-reviews.sql` creates the log of identity mapping decisions

The Premier League evidence tables used by the senior evaluation aren't created here. See [Premier League evidence data](#premier-league-evidence-data).

These scripts only run when the data volume is empty. If your volume was created before `04-document-chunks.sql` existed, either reset it as below or run that script by hand with `psql` (after switching to the pgvector image). To re-run them after editing, or to get back to a clean dataset:

```bash
docker compose down -v   # deletes the volume and all data
docker compose up -d
```

Other useful commands:

```bash
docker compose ps        # check status / health
docker compose down      # stop (keeps data)
docker compose logs -f   # follow database logs

# open a psql shell
docker exec -it nestjs-playground-postgres psql -U appuser -d players
```

TypeORM's `synchronize` is off: the SQL scripts in `db/init/` own the schema.

## Container image and Kubernetes

The `Dockerfile` is a multi-stage build that produces a small `node:22-alpine` image. It contains only `dist/` and production dependencies, runs as the non-root `node` user and listens on 8082.

```bash
docker build -t nestjs-playground:latest .

# Run it against the local compose database
docker run --rm -p 8082:8082 \
  -e DB_HOST=host.docker.internal -e DB_PORT=5433 -e DB_NAME=players \
  -e DB_USER=appuser -e DB_PASSWORD=mypassword \
  nestjs-playground:latest
```

`k8s/` holds a Deployment (2 replicas, hardened security context), a Service (port 80 → 8082) and a ConfigMap for the non-secret settings. The Secret isn't part of the kustomization, so create it separately:

```bash
kubectl create secret generic nestjs-playground-db \
  --from-literal=DB_USER=appuser --from-literal=DB_PASSWORD='<password>'

kubectl apply -k k8s
kubectl port-forward svc/nestjs-playground 8082:80
```

The readiness probe uses `/health/ready`, which returns 503 if the database doesn't answer a ping within 1.5 s. When that happens, Kubernetes stops sending traffic to the pod. The liveness probe uses `/status`, which doesn't touch the database, so a database outage doesn't restart the pods.

Before you deploy, set the `image:` in `k8s/deployment.yaml` to an image you've pushed to a registry, and set `DB_HOST` in `k8s/configmap.yaml` to your Postgres host. The `db/init` scripts aren't in the image, so run them against the target database separately.

## Deploying to AWS Lightsail

The service runs on a single Lightsail instance in eu-west-2. Docker Compose runs three containers on it: Caddy, the API and Postgres. Terraform in `infra/lightsail/` creates the instance, and `scripts/deploy.sh` is used to put a new version on it.

```
internet :80/:443 -> caddy -> api (127.0.0.1:8082) -> postgres
```

### Why Lightsail

I wanted somewhere cheap and simple to run this. Lightsail gives me one Ubuntu VM with a static IP and a firewall for a fixed monthly price, which is all this project needs. ECS or EKS with RDS would have meant load balancers, clusters and a managed database, all costing extra, for what is a playground app.

It also means the server runs the same Docker Compose setup I use locally, and because it's all in Terraform plus `bootstrap.sh`, I can tear it down and rebuild it whenever I like.

The `k8s/` manifests are still in the repo in case I move it to Kubernetes later.

### Why Caddy

Caddy is the reverse proxy in front of the API. The config in `infra/lightsail/Caddyfile` is just:

```
{$PUBLIC_HOSTNAME} {
    reverse_proxy api:8082
}
```

The main reason for using it is HTTPS. Give Caddy a hostname and it gets a Let's Encrypt certificate, renews it and redirects HTTP to HTTPS on its own. With Nginx I'd have to set up certbot and a renewal job myself.

I don't own a domain for this, so the hostname is the static IP with dashes on the end of `.sslip.io`, e.g. `35-178-124-114.sslip.io`. [sslip.io](https://sslip.io) resolves that back to the IP, which is enough for Let's Encrypt to issue a certificate.

`bootstrap.sh` works out `PUBLIC_HOSTNAME` from the static IP, so the Caddyfile doesn't need changing if the IP changes.

A few other bits:

- The API is only bound to `127.0.0.1:8082`, so everything goes through Caddy. The Lightsail firewall only opens 80, 443 and 22 (SSH from my IP only).
- Certificates are stored in the `caddy-data` volume so a restart doesn't request new ones and run into Let's Encrypt's rate limits.

### How a release works

1. On every push to `main`, CI (`.github/workflows/ci.yml`) lints, tests and builds, then pushes the image to GHCR tagged `latest` and `sha-<commit>`.
2. On the server, `compose.prod.yaml` uses `ghcr.io/chrisp1985/nestjs-playground:sha-${DEPLOY_COMMIT}`. `DEPLOY_COMMIT` is set in `/opt/nestjs-playground/.env.runtime`, so I always know exactly which commit is running rather than relying on `latest`.
3. `deploy.sh` pulls the new image first, switches over, and rolls back if the new version doesn't come up healthy.

Recent changes to the deployment:

- The hostname used to be hard-coded in the root `Caddyfile`. It's now passed in as `PUBLIC_HOSTNAME`, set from the static IP.
- The server pulls the image CI built for that commit instead of building it on the instance, so what runs is what passed CI.
- `deploy.sh` now checks the Compose config and pulls the image before switching, then rolls back to the previous commit if the readiness check fails.

### What you need

- Terraform 1.5 or later
- AWS credentials Terraform can use (`aws configure` or `AWS_PROFILE`) with access to Lightsail
- The GHCR package `ghcr.io/chrisp1985/nestjs-playground` set to public, as the instance doesn't log in to GHCR
- The Lightsail default SSH key for eu-west-2, from the Lightsail console under Account > SSH keys

### Setting up the instance

1. Push to `main` and wait for the CI workflow to pass, including the `publish-image` job. This is the version the instance will start with.

2. Create `infra/lightsail/terraform.tfvars` (it's gitignored):

   ```hcl
   ssh_cidr      = "203.0.113.10/32"                          # your public IP
   deploy_commit = "bfd6872bc47f036c805f7f04418559b9cc6c625f"  # full commit SHA
   ```

   `git rev-parse HEAD` gives you the SHA and `curl https://checkip.amazonaws.com` gives you your IP.

3. Run Terraform:

   ```bash
   cd infra/lightsail
   terraform init
   terraform plan
   terraform apply
   terraform output public_ip
   ```

4. Give it a few minutes. On first boot `bootstrap.sh` installs Docker, downloads the repo at `deploy_commit` into `/opt/nestjs-playground`, generates a random DB password, writes it to `.env.runtime` along with `DEPLOY_COMMIT` and `PUBLIC_HOSTNAME`, then starts the containers. Postgres runs the `db/init/` scripts on its first start, so the players are seeded.

5. Check it's up, using the IP with dashes instead of dots:

   ```bash
   curl https://35-178-124-114.sslip.io/health/ready
   ```

   Swagger is at `https://<hostname>/api`.

The Terraform state is local (and gitignored), so run Terraform from the same machine each time.

### Deploying a new version

This only replaces the API container. Postgres and its data aren't touched.

1. Push to `main` and wait for `publish-image` to pass.
2. Get the full SHA with `git rev-parse origin/main`.
3. SSH on and run the deploy script:

   ```bash
   ssh -i LightsailDefaultKey-eu-west-2.pem ubuntu@<public_ip>
   sudo /opt/nestjs-playground/scripts/deploy.sh <commit-sha>
   ```

What the script does:

1. Checks it's been given a full 40 character SHA and is running as root.
2. Reads the current `DEPLOY_COMMIT` and `PUBLIC_HOSTNAME` from `.env.runtime`.
3. Checks the Compose config and pulls the new image. If the image isn't there yet (e.g. CI is still running) it stops, and the current version carries on running.
4. Updates `DEPLOY_COMMIT` in `.env.runtime` and recreates the `api` container.
5. Hits `https://<PUBLIC_HOSTNAME>/health/ready` for up to about 30 seconds.
6. If that fails, it puts the old `DEPLOY_COMMIT` back, restarts the old image and checks again. It exits with an error either way, and prints `CRITICAL: Rollback failed` if the old version doesn't come back.

To roll back manually, run `deploy.sh` with the last good SHA.

### Gotchas

- `deploy.sh` only changes the image. `compose.prod.yaml`, the Caddyfile, `db/init/` and `deploy.sh` itself stay as they were in the commit the instance was first built from. If those change, copy them onto the server or rebuild the instance.
- Don't change `deploy_commit` in Terraform for normal releases. Lightsail can't update user data in place, so Terraform will destroy and recreate the instance, which wipes the database. The static IP stays the same.
- The Lightsail Caddyfile lets every method through, so `POST`, `PATCH` and `DELETE` work on the public instance. The old root `Caddyfile` blocked these with a 405.
- `infra/lightsail/compose.prod.yaml` still uses `postgres:17`, which doesn't have pgvector, so `04-document-chunks.sql` would fail there and policy retrieval wouldn't work. It needs switching to `pgvector/pgvector:pg17` (and the script running against the existing database) before the policy work is deployed.
- The root `Caddyfile` and `docker-compose.prod.yml` are from my first manual setup, which built the image on the server. The Terraform setup uses the files in `infra/lightsail/` instead.

Handy commands on the instance:

```bash
cd /opt/nestjs-playground
sudo docker compose --env-file .env.runtime -f compose.prod.yaml ps
sudo docker compose --env-file .env.runtime -f compose.prod.yaml logs -f api
sudo grep DEPLOY_COMMIT .env.runtime        # which commit is live
sudo cat /var/log/nestjs-bootstrap.log      # first boot output
```

`terraform destroy` in `infra/lightsail/` removes the lot.

## Tests

```bash
npm test             # unit tests (no database needed)
npm run test:e2e     # end-to-end tests against the real database
npm run test:cov     # unit tests with coverage
npm run lint         # oxlint
npm run format       # prettier
```

The unit tests mock the database. They cover the controllers, the players service (filter, sort and pagination logic, 404 handling), the DTO validation rules, and the generated Swagger document (`src/swagger.spec.ts`, which fails if an endpoint or field is missing from the docs).

The scouting tests mock SQS, HTTP and the Anthropic client, so they don't need AWS or an API key. They cover:

- `scouting.service.spec.ts`: a successful call, retry after a `503`, timeouts, the overall deadline and `404` mapping for the upstream call
- `sqs-publisher.service.spec.ts`, `sqs-consumer.service.spec.ts`: publishing (including SQS errors and a missing message ID), deleting processed messages and leaving failed ones on the queue
- `scouting-report.service.spec.ts`: the processing pipeline (including mapping retrieved policy chunks to `PolicyContext` for the LLM), skipping completed reports without retrieving policies, and refusing to save an unsupported LLM recommendation
- `policy-context.service.spec.ts`: the fixed promotion query and limit sent to retrieval, an empty result, and a retrieval failure being passed up
- `llm.anthropic.service.spec.ts`: parsing a completed Claude response, and rejecting one cut off by the token limit
- `senior-scouting-*.spec.ts`, `senior-scouting-evaluation.dto.spec.ts`: per-90 maths, evidence lookup, and evaluation parsing
- `training-policy-retrieval.spec.ts`, `llm/evals/scouting-recommendation.spec.ts`: policy ranking and the early recommendation eval cases

The document and embedding tests don't need a Voyage key either:

- `document-ingestion.service.spec.ts`: page text and metadata from a PDF, and failing on a missing or corrupt file
- `document-chunking.service.spec.ts`: overlap, chunk IDs and metadata, bad options, empty and short pages, and getting the same chunks every time
- `document-embedding.service.spec.ts`: each chunk comes back with its vector and the model name
- `document-persistence.service.spec.ts`, `document-retrieval.service.spec.ts`: saving chunks in a transaction, and the retrieval query, model filter and input checks (the database is mocked)
- `embedding.fake.service.spec.ts`, `embedding.voyage.service.spec.ts`: the fake's output, and for Voyage: the request (including `input_type`), rejecting blank input or the wrong number of dimensions, and passing API errors through
- `test/integration/document-pipeline.integration.spec.ts`: ingests and chunks the real `promotion-policy.pdf`. It's a `.spec.ts` so it runs with `npm test`

The e2e tests boot the whole application against the seeded Postgres, so run `docker compose up -d` first. They cover filtering, validation errors, the full create → update → delete cycle, and the `/api` and `/api-json` docs. The write tests delete the player they create, so the seed data stays intact.

`api-football-evidence` needs only the database. It works in a temporary schema of its own and never contacts API-Football:

```bash
node --env-file=.env node_modules/vitest/vitest.mjs run --config vitest.config.e2e.ts test/api-football-evidence.e2e-spec.ts
```

**Some e2e tests poll the real SQS queues.** `academy`, `app` and `metrics` start the whole app with its consumers, so they receive messages from whatever queues your `.env` names. Point the queue URLs and AWS credentials at something harmless first. `transfer-analysis-execution` replaces every consumer.

## Project structure

```
db/init/              SQL run by Postgres on first start (schema + seed data)
src/
  main.ts             Bootstrap; listens on PORT (default 8082)
  swagger.ts          OpenAPI document and Swagger UI setup (/api)
  app.module.ts       Root module: config loading and TypeORM connection
  config/             Env var validation schema and typed config namespaces
  app.controller.ts   GET /status
  app.service.ts
  health/             GET /health/ready: Terminus DB readiness check
  players/            /players CRUD: entity, DTOs (validation), service, controller
  common/             Global exception filter, request ID middleware
  metrics/            GET /metrics and the HTTP timing interceptor (prom-client)
  scouting/           Scouting endpoints, upstream client, report pipeline, policy context, senior evidence
  llm/                LlmService abstraction, Anthropic and fake implementations, output parsers, evals
  sqs/                SQS publisher and long-polling consumer for scouting requests
  documents/          PDF ingestion, chunking, embedding, pgvector persistence and retrieval
  embeddings/         EmbeddingService abstraction, Voyage and fake implementations, cosine similarity
test/                 End-to-end tests, plus test/integration/ for the document pipeline
documents/policies/   Policy PDFs to be ingested (promotion-policy.pdf)
scripts/mock-scouting.cjs  Mock upstream scouting service on port 4000
scripts/import-senior-players.ts  Maps Premier League players to our players by name
scripts/test-embeddings.ts  Quick real-Voyage check that similar meanings score higher
scripts/test-document-retrieval.ts  Ingests, embeds and stores the promotion policy, then runs a sample search
resources/            Premier League source data (CSV) for the senior evaluation
infra/sqs/            Terraform for the scouting queue and its dead-letter queue
k8s/                  Kubernetes manifests (kustomize)
infra/lightsail/      Terraform, bootstrap script, Compose file and Caddyfile for Lightsail
scripts/deploy.sh     Deploys a CI-built image to Lightsail, with rollback
.github/workflows/    CI: lint, test, build, publish image to GHCR
Dockerfile            Production container image
docker-compose.yml    Local Postgres
.env.example          Template for local .env
```

## Troubleshooting

- **`npm install` fails with `Cannot read properties of null (reading 'edgesOut')`**: a bug in npm 10.9.x when resolving Vitest's peer dependencies. Install with a newer npm instead (`npx npm@11 install`), or upgrade npm globally. The Dockerfile also uses npm 11, because npm 10's `npm ci` rejects lockfiles that npm 11 writes.
- **`Bind for 0.0.0.0:5433 failed: port is already allocated`**: something else is using port 5433. Change the host port in `docker-compose.yml` (e.g. `"5434:5432"`) and set `DB_PORT` in `.env` to match.
- **App fails to start with `Config validation error: ... is required`**: there's no `.env` file, or a variable is missing from it. Run `cp .env.example .env`.
- **App fails to start with `ECONNREFUSED`**: the database isn't running. Run `docker compose up -d` and wait until `docker compose ps` shows it as healthy.
- **`/players` returns no players or old data**: the init scripts only run on an empty volume. Reset with `docker compose down -v && docker compose up -d`.
- **e2e tests fail on `total: 50` or the first player**: players you added, edited or deleted by hand (for example through Swagger's "Try it out") are still in the database. Reset it as above.
- **App fails to start with `Configuration key "SCOUTING_QUEUE_URL" does not exist`** (or `AWS_REGION`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`): add it to `.env`. For local work without an Anthropic key, set `LLM_PROVIDER=fake`.
- **Scouting report stays `queued`**: check the app logs for `SQS processing failed`. Common causes: the mock scouting service isn't running on port 4000, the Premier League evidence tables are missing, policy retrieval failed (Voyage error, or no `document_chunks` table), or the LLM answer failed validation.
- **`type "vector" does not exist` or `relation "document_chunks" does not exist`**: the database is on plain `postgres:17` or the volume predates `04-document-chunks.sql`. Pull the pgvector image and reset the volume (`docker compose down -v && docker compose up -d`).
- **Reports say no applicable policy was supplied**: no chunks are stored for the current embedding model. Load them with `scripts/test-document-retrieval.ts`, and make sure `EMBEDDING_PROVIDER`/`VOYAGE_EMBEDDING_MODEL` match what they were stored with. After 3 attempts the message moves to `nestjs-playground-scouting-dlq`.
- **`400` with `property X should not exist`**: the request included a field or query parameter the API doesn't accept. Check the spelling against the tables above or Swagger UI.
