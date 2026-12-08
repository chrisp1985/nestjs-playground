import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';

const MAX_DOCUMENT_SIZE = 5 * 1024 * 1024;

@Injectable()
export class S3StorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly expirySeconds: number;

  constructor(config: ConfigService) {
    this.client = new S3Client({
      region: config.getOrThrow<string>('AWS_REGION'),
    });

    this.bucket = config.getOrThrow<string>(
      'S3_DOCUMENTS_BUCKET',
    );

    this.expirySeconds = Number(
      config.getOrThrow<string>(
        'S3_PRESIGNED_URL_EXPIRY_SECONDS',
      ),
    );
  }

  async generateUploadUrl(
    objectKey: string,
    contentType: string,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      ContentType: contentType,
    });

    return getSignedUrl(this.client, command, {
      expiresIn: this.expirySeconds,
    });
  }

  async downloadObject(
      objectKey: string,
      versionId?: string,
  ): Promise<Buffer> {
      const command = new GetObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          VersionId: versionId,
      });

      const response = await this.client.send(command);

      if (!response.Body) {
          throw new Error('S3 object body is missing.');
      }

      if (
          response.ContentLength === undefined ||
          response.ContentLength > MAX_DOCUMENT_SIZE
      ) {
          if (response.Body instanceof Readable) {
              response.Body.destroy();
          }

          throw new Error('Invalid document size.');
      }

      const bytes = await response.Body.transformToByteArray();

      if (bytes.byteLength > MAX_DOCUMENT_SIZE) {
          throw new Error('Document exceeds maximum size.');
      }

      return Buffer.from(bytes);
  }  
}