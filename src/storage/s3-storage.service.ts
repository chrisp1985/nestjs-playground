import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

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
}