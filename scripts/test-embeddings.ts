import axios from 'axios';
import { VoyageEmbeddingService } from '../src/embeddings/embedding.voyage.service.js';
import { cosineSimilarity } from '../src/embeddings/cosine-similarity.js';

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

  const service = new VoyageEmbeddingService(
    client,
    process.env.VOYAGE_EMBEDDING_MODEL ?? 'voyage-4-lite',
  );

  const query = await service.embed(
    'What are the requirements for player promotion?',
    'query',
  );

  const relevantDocument = await service.embed(
    'Academy players must demonstrate sufficient technical ability before progressing to the senior squad.',
    'document',
  );

  const irrelevantDocument = await service.embed(
    'The stadium car park closes two hours after the match.',
    'document',
  );

  console.log({
    model: service.model,
    dimensions: query.length,
    relevantSimilarity: cosineSimilarity(
      query,
      relevantDocument,
    ),
    irrelevantSimilarity: cosineSimilarity(
      query,
      irrelevantDocument,
    ),
  });
}

void main();