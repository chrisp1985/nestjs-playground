import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AxiosInstance } from 'axios';
import { VoyageEmbeddingService } from './embedding.voyage.service.js';
import { GoneException } from '@nestjs/common';

describe('VoyageEmbeddingService', () => {
  const post = vi.fn();

  const client = {
    post,
  } as unknown as AxiosInstance;

  const service = new VoyageEmbeddingService(
    client,
    'voyage-4-lite',
  );

  const validEmbedding = Array<number>(1024).fill(0.1);

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns a valid embedding from Voyage', async () => {
    post.mockResolvedValue({
      data: {
        data: [
          {
            embedding: validEmbedding,
            index: 0,
          },
        ],
      },
    });

    const result = await service.embed('Player promotion policy');

    expect(result).toEqual(validEmbedding);

    expect(post).toHaveBeenCalledWith('/v1/embeddings', {
      input: ['Player promotion policy'],
      model: 'voyage-4-lite',
      input_type: 'document',
      output_dimension: 1024,
      truncation: false,
    });
  });

  it('contains input_type query in the http request', async () => {
    post.mockResolvedValue({
      data: {
        data: [
          {
            embedding: validEmbedding,
            index: 0,
          },
        ],
      },
    });    
    await service.embed('Promotion criteria', 'query');
    expect(post).toHaveBeenCalledWith('/v1/embeddings', {
      input: ['Promotion criteria'],
      model: 'voyage-4-lite',
      input_type: 'query',
      output_dimension: 1024,
      truncation: false,
    });
  });  

  it('rejects when Voyage returns invalid embedding dimensions', async () => {
    post.mockResolvedValue({
      data: {
        data: [
          {
            embedding: [0.1, 0.2, 0.3],
            index: 0,
          },
        ],
      },
    });   
    await expect(service.embed('Promotion criteria'))
    .rejects.toThrow('Invalid embedding returned by Voyage')
  }); 

  it('rejects when an empty string is passed', async () => {
    await expect(service.embed('')).rejects.toThrow('Embedding input cannot be empty');
    expect(post).not.toHaveBeenCalled();
  }); 

  it('propagates errors from the external API', async () => {
    const error = new Error('Voyage unavailable');

    post.mockRejectedValue(error);

    await expect(service.embed('Promotion criteria'))
      .rejects.toThrow('Voyage unavailable');
  });
});