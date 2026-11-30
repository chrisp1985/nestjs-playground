import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import axios from 'axios';
import { EmbeddingService } from './embedding.service.js';
import { FakeEmbeddingService } from './embedding.fake.service.js';
import { VoyageEmbeddingService } from './embedding.voyage.service.js';

@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: EmbeddingService,
      inject: [ConfigService],
      useFactory: (
        config: ConfigService,
      ): EmbeddingService => {
        const provider = config.get<string>(
          'EMBEDDING_PROVIDER',
          'fake',
        );

        if (provider === 'fake') {
          return new FakeEmbeddingService();
        }

        if (provider !== 'voyage') {
          throw new Error(
            `Unsupported EMBEDDING_PROVIDER: ${provider}`,
          );
        }

        const apiKey = config.getOrThrow<string>(
          'VOYAGE_API_KEY',
        );

        const model = config.getOrThrow<string>(
          'VOYAGE_EMBEDDING_MODEL',
        );

        const client = axios.create({
          baseURL: 'https://api.voyageai.com',
          timeout: 20_000,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
        });

        return new VoyageEmbeddingService(client, model);
      },
    },
  ],
  exports: [EmbeddingService],
})
export class EmbeddingModule {}