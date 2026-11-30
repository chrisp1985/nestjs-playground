import type { AxiosInstance } from 'axios';
import { EmbeddingService } from './embedding.service.js';
import type { EmbeddingInputType } from './embedding.service.js';

type VoyageEmbeddingResponse = {
  data: {
    embedding: number[];
    index: number;
  }[];
};

export class VoyageEmbeddingService extends EmbeddingService {
  constructor(
    private readonly client: AxiosInstance,
    public readonly model: string,
  ) {
    super();
  }

  async embed(
    text: string,
    inputType: EmbeddingInputType = 'document',
  ): Promise<number[]> {
    if (!text.trim()) {
      throw new Error('Embedding input cannot be empty');
    }

    const response = await this.client.post<VoyageEmbeddingResponse>(
      '/v1/embeddings',
      {
        input: [text],
        model: this.model,
        input_type: inputType,
        output_dimension: 1024,
        truncation: false,
      },
    );

    const embedding = response.data.data?.[0]?.embedding;

    if (
      !Array.isArray(embedding) ||
      embedding.length !== 1024 ||
      !embedding.every(Number.isFinite)
    ) {
      throw new Error('Invalid embedding returned by Voyage');
    }

    return embedding;
  }
}