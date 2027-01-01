import { writeFile } from 'node:fs/promises';
import {
  REVIEW_FILE_VERSION,
  type BatchApproval,
  type ClubMappingReview,
} from './mapping-review.rules.js';

/* Kept out of the command itself, which runs as soon as it is imported. */

/** Fails if the file exists: it can hold somebody's decisions. */
export async function writeReviewFile(
  path: string,
  review: ClubMappingReview,
): Promise<void> {
  const file = {
    version: REVIEW_FILE_VERSION,
    createdAt: new Date(),
    ...review,
  };

  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx' });
}

/** 1 when a mapping was refused, so that a script does not go on. */
export function batchExitCode({ accepted }: Pick<BatchApproval, 'accepted'>) {
  return accepted ? 0 : 1;
}
