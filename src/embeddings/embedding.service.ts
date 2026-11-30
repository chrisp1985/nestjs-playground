export type EmbeddingInputType = 'document' | 'query';

export abstract class EmbeddingService {
  abstract readonly model: string;

  abstract embed(
    text: string,
    inputType?: EmbeddingInputType,
  ): Promise<number[]>;
}