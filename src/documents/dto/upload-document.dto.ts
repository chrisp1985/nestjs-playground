import { IsString, Matches, MaxLength } from 'class-validator';

export class UploadDocumentDto {
  @IsString()
  @MaxLength(100)
  @Matches(/^[A-Za-z0-9_-]+$/)
  documentId!: string;

  @IsString()
  @MaxLength(50)
  @Matches(/^\d+(\.\d+)*$/)
  version!: string;
}