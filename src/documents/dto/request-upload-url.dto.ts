import { Equals } from 'class-validator';
import { UploadDocumentDto } from './upload-document.dto.js';

export class RequestUploadUrlDto extends UploadDocumentDto {
    @Equals('application/pdf')
    contentType!: string;
}