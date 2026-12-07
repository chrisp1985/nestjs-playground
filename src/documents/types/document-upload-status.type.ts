export const DOCUMENT_UPLOAD_STATUSES = [
  'pending_upload',
  'queued',
  'processing',
  'completed',
  'failed',
] as const;

export type DocumentUploadStatus =
  (typeof DOCUMENT_UPLOAD_STATUSES)[number];