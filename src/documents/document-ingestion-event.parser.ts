import type {
    DocumentIngestionEvent,
} from './types/document-ingestion-event.type.js';

function isRecord(
    value: unknown,
): value is Record<string, unknown> {
    return (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value)
    );
}

export function parseDocumentIngestionEvents(
    body: string,
): DocumentIngestionEvent[] {
    const payload: unknown = JSON.parse(body);

    if (!isRecord(payload)) {
        throw new Error('Invalid S3 event payload.');
    }

    if (payload.Event === 's3:TestEvent') {
        return [];
    }

    if (!Array.isArray(payload.Records)) {
        throw new Error('S3 event records are missing.');
    }

    return payload.Records.map(
        (record: unknown): DocumentIngestionEvent => {
            if (
                !isRecord(record) ||
                record.eventSource !== 'aws:s3' ||
                typeof record.eventName !== 'string' ||
                !record.eventName.startsWith('ObjectCreated:') ||
                !isRecord(record.s3)
            ) {
                throw new Error('Invalid S3 event record.');
            }

            const { bucket, object } = record.s3;

            if (
                !isRecord(bucket) ||
                typeof bucket.name !== 'string' ||
                !isRecord(object) ||
                typeof object.key !== 'string' ||
                typeof object.size !== 'number' ||
                !Number.isSafeInteger(object.size) ||
                object.size < 0
            ) {
                throw new Error('Invalid S3 object metadata.');
            }

            return {
                bucket: bucket.name,
                objectKey: decodeURIComponent(
                    object.key.replace(/\+/g, ' '),
                ),
                size: object.size,
                versionId:
                    typeof object.versionId === 'string'
                        ? object.versionId
                        : undefined,
            };
        },
    );
}