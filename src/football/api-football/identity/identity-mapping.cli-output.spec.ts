import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  batchExitCode,
  writeReviewFile,
} from './identity-mapping.cli-output.js';
import {
  REVIEW_FILE_VERSION,
  type ClubMappingReview,
} from './mapping-review.rules.js';

describe('writeReviewFile', () => {
  const none = {
    players: 0,
    approved: 0,
    withoutApprovedMapping: 0,
    awaitingReview: 0,
  };
  const review: ClubMappingReview = {
    club: { clubId: 't_1', name: 'Club', mappings: [] },
    totals: { club: none, allPlayers: none },
    mappings: [],
  };
  let folder: string;
  let path: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'mapping-review-'));
    path = join(folder, 'review.json');
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('writes the review with its version', async () => {
    await writeReviewFile(path, review);

    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      version: REVIEW_FILE_VERSION,
      createdAt: expect.any(String),
      ...review,
    });
  });

  it('refuses an existing file, and leaves it as it is', async () => {
    await writeFile(path, 'decisions');

    await expect(writeReviewFile(path, review)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await readFile(path, 'utf8')).toBe('decisions');
  });
});

describe('batchExitCode', () => {
  it('fails a refused batch only', () => {
    expect(batchExitCode({ accepted: false })).toBe(1);
    expect(batchExitCode({ accepted: true })).toBe(0);
  });
});
