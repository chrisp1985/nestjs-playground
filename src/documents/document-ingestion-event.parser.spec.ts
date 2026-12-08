import { describe, expect, it } from 'vitest';
import {
    parseDocumentIngestionEvents,
} from './document-ingestion-event.parser.js';

describe('parseDocumentIngestionEvents', () => {
    const validRecord = {
        eventSource: 'aws:s3',
        eventName: 'ObjectCreated:Put',
        s3: {
            bucket: {
                name: 'test-bucket',
            },
            object: {
                key: 'POL-001/1.0/test.pdf',
                size: 188833,
                versionId: 'test-version-id',
            },
        },
    };  

    it('parses a valid S3 object creation event', () => {
        const body = JSON.stringify({
            Records: [validRecord],
        });

        const result = parseDocumentIngestionEvents(body);

        expect(result).toEqual([
            {
                bucket: 'test-bucket',
                objectKey: 'POL-001/1.0/test.pdf',
                size: 188833,
                versionId: 'test-version-id',
            },
        ]);
    });

    it('parses multiple S3 event records', () => {
        const additionalValidRecord = {
            eventSource: 'aws:s3',
            eventName: 'ObjectCreated:Put',
            s3: {
                bucket: {
                    name: 'test-bucket',
                },
                object: {
                    key: 'POL-002/1.0/test.pdf',
                    size: 188733,
                    versionId: 'test-version-id-1',
                },
            },
        };    

        const body = JSON.stringify({
            Records: [validRecord, additionalValidRecord],
        });

        const result = parseDocumentIngestionEvents(body);

        expect(result).toEqual([
            {
                bucket: 'test-bucket',
                objectKey: 'POL-001/1.0/test.pdf',
                size: 188833,
                versionId: 'test-version-id',
            },
            {
                bucket: 'test-bucket',
                objectKey: 'POL-002/1.0/test.pdf',
                size: 188733,
                versionId: 'test-version-id-1',
            },            
        ]);
    });

    it('ignores S3 configuration test events', () => {

        const body = JSON.stringify({
            Event: 's3:TestEvent',
        });

        const result = parseDocumentIngestionEvents(body);

        expect(result).toEqual([]);
    });

    it('rejects malformed JSON', () => {
        expect(() => parseDocumentIngestionEvents('My Test'))
            .toThrow(SyntaxError);
    });

    it('rejects a payload without records', () => {
        const body = JSON.stringify({});

        expect(() => parseDocumentIngestionEvents(body))
            .toThrow('S3 event records are missing.');
    });

    it('rejects an unsupported event type', () => {
        const unsupportedEvent = {
            ...validRecord,
            eventName: 'ObjectRemoved:Delete',
        };

        const body = JSON.stringify({
            Records: [unsupportedEvent],
        });

        expect(() => parseDocumentIngestionEvents(body))
            .toThrow('Invalid S3 event record.');
    });

    it('rejects invalid object metadata', () => {
        const unsupportedMetadata = {
            eventSource: 'aws:s3',
            eventName: 'ObjectCreated:TestEvent',
            s3: {
                bucket: {
                    name: 'test-bucket',
                },
                myOwnObjects: {
                    name: 'Chris'
                }
            },
        };        
        const body = JSON.stringify({
            Records: [unsupportedMetadata],
        });
        expect(() => parseDocumentIngestionEvents(body))
            .toThrow('Invalid S3 object metadata.');
            });

    it('decodes URL-encoded object keys', () => {
        const validRecord = {
            eventSource: 'aws:s3',
            eventName: 'ObjectCreated:Put',
            s3: {
                bucket: {
                    name: 'test-bucket',
                },
                object: {
                    key: 'POL-001/1.0/my+test%20file.pdf',
                    size: 188833,
                    versionId: 'test-version-id',
                },
            },
        };    

        const body = JSON.stringify({
            Records: [validRecord],
        });
        
        const result = parseDocumentIngestionEvents(body);

        expect(result).toEqual([
            {
                bucket: 'test-bucket',
                objectKey: 'POL-001/1.0/my test file.pdf',
                size: 188833,
                versionId: 'test-version-id',
            },
        ]);
    });   
    
    it('rejects an invalid S3 event payload', () => {
        const body = JSON.stringify('My Test');

        expect(() => parseDocumentIngestionEvents(body))
            .toThrow('Invalid S3 event payload.');
    });    
});