import { Injectable } from '@nestjs/common';
import { EmbeddingService } from './embedding.service.js';

@Injectable()
export class FakeEmbeddingService extends EmbeddingService {
  readonly model = 'fake-v1';

  async embed(text: string): Promise<number[]> {
    const vector = [0, 0, 0, 0];

    for (let i = 0; i < text.length; i++) {
      vector[i % vector.length] += text.charCodeAt(i);
    }

    const magnitude = Math.sqrt(
      vector.reduce((sum, value) => sum + value ** 2, 0),
    );

    return magnitude === 0
      ? vector
      : vector.map((value) => value / magnitude);
  }
}