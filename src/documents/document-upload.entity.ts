import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import type {
  DocumentUploadStatus,
} from './types/document-upload-status.type.js';

@Entity('document_uploads')
export class DocumentUpload {
  @PrimaryGeneratedColumn('uuid')
  uploadId!: string;

  @Column({ type: 'varchar', length: 255 })
  documentId!: string;

  @Column({ type: 'varchar', length: 50 })
  version!: string;

  @Column({ type: 'text', unique: true })
  objectKey!: string;

  @Column({ type: 'varchar', length: 100 })
  contentType!: string;

  @Column({
    type: 'varchar',
    length: 30,
    default: 'pending_upload',
  })
  status!: DocumentUploadStatus;

  @Column({ type: 'text', nullable: true })
  errorMessage!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ type: 'uuid', nullable: true })
  processingToken!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  processingExpiresAt!: Date | null;  
}