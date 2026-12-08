import 'reflect-metadata';
import axios from 'axios';
import { resolve } from 'node:path';
import { DataSource } from 'typeorm';
import { VoyageEmbeddingService } from '../src/embeddings/embedding.voyage.service.js';
import { DocumentIngestionService } from '../src/documents/document-ingestion.service.js';
import { DocumentChunkingService } from '../src/documents/document-chunking.service.js';
import { DocumentEmbeddingService } from '../src/documents/document-embedding.service.js';
import { DocumentPersistenceService } from '../src/documents/document-persistence.service.js';
import { DocumentRetrievalService } from '../src/documents/document-retrieval.service.js';

async function main() {
  const apiKey = process.env.VOYAGE_API_KEY;

  if (!apiKey) {
    throw new Error('VOYAGE_API_KEY is missing');
  }

  const client = axios.create({
    baseURL: 'https://api.voyageai.com',
    timeout: 20_000,
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  });

  const embeddingService = new VoyageEmbeddingService(
    client,
    process.env.VOYAGE_EMBEDDING_MODEL ?? 'voyage-4-lite',
  );

  const dataSource = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    username: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    synchronize: false,
  });

  await dataSource.initialize();

  try {
    const ingestionService = new DocumentIngestionService();
    const chunkingService = new DocumentChunkingService();

    const documentEmbeddingService =
      new DocumentEmbeddingService(embeddingService);

    const persistenceService =
      new DocumentPersistenceService(dataSource);

    const retrievalService = new DocumentRetrievalService(
      dataSource,
      embeddingService,
    );

    // const document = await ingestionService.ingest(
    //   resolve('documents/policies/promotion-policy.pdf'),
    //   'POL-001',
    //   '1.0',
    // );

    // const chunks = chunkingService.chunk(document, {
    //   chunkSize: 50,
    //   overlap: 10,
    // });

    // console.log('Chunks generated:', chunks.length);

    // const embeddedChunks =
    //   await documentEmbeddingService.embedChunks(chunks);

    // console.log('Chunks embedded:', embeddedChunks.length);

    // await persistenceService.saveChunks(embeddedChunks);

    // console.log('Chunks persisted successfully');

    const search = 'What are the requirements for player promotion?';

    const results = await retrievalService.retrieve(search, 10);

    console.log('Search query:', search);
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await dataSource.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});