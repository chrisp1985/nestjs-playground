import { describe, it, expect } from 'vitest';
import { FakeEmbeddingService } from './embedding.fake.service.js';

describe('FakeEmbeddingService', () => {
  const service = new FakeEmbeddingService();

  it('returns an embedding with four dimensions', async () => {
    const result = await service.embed('Player promotion policy');

    expect(result).toHaveLength(4);
  });

  it('produces identical vectors when text is identical', async () => {
    const result1 = await service.embed('Player promotion policy');
    const result2 = await service.embed('Player promotion policy');

    expect(result1).toEqual(result2);
  });
  
  it('produces different vectors when input is different', async () => {
    const result1 = await service.embed('Player promotion policy');
    const result2 = await service.embed('Different promotion policy');

    expect(result1).not.toEqual(result2);
  });
  
  it('returns zero vectors when input is empty', async () => {
    const result = await service.embed('');

    expect(result).toEqual([0,0,0,0]);
  });  
});