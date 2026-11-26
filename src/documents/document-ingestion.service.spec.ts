import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { DocumentIngestionService } from './document-ingestion.service.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unlink } from 'node:fs';

describe('DocumentIngestionService', () => {
  const service = new DocumentIngestionService();

    it('extracts text and metadata from a policy PDF', async () => {
        const filePath = resolve(
            'documents/policies/promotion-policy.pdf',
        );

        const result = await service.ingest(
            filePath,
            'POL-001',
            '1.0',
        );

        expect(result.documentId).toBe('POL-001');
        expect(result.version).toBe('1.0');
        expect(result.sourceFilename).toBe('promotion-policy.pdf');
        expect(result.pages.length).toBeGreaterThan(0);
        expect(result.pages[0].pageNumber).toBe(1);

        const text = result.pages
            .map((page) => page.text)
            .join('\n');

        expect(text).toContain('Promotion');
        expect(text).toContain('80');
    });

    it('rejects ingestion when the document does not exist', async () => {
        await expect(
            service.ingest(
            'documents/policies/non-existent.pdf',
            'POL-002',
            '1.0',
            ),
        ).rejects.toThrow();
    });  

    it('errors when the document is corrupted', async () => {          
        const tempDir = await mkdtemp(join(tmpdir(), 'scouting-'));
        const tempFile = join(tempDir, 'corrupted.pdf');
        try {
            await writeFile(tempFile, 'incorrect text.');

            await expect(
                service.ingest(
                tempFile,
                'POL-002',
                '1.0',
                ),
            ).rejects.toThrow();
        }
        finally {
            await rm(tempDir, { recursive: true, force: true });
        }
    });   
});