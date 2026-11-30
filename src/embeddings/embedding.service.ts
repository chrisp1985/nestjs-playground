export abstract class EmbeddingService {
  abstract readonly model: string;

  abstract embed(text: string): Promise<number[]>;
}