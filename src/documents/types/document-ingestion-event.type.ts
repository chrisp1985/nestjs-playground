export type DocumentIngestionEvent = {
    bucket: string;
    objectKey: string;
    size: number;
    versionId?: string;
};