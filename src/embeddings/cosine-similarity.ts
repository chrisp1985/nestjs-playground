export function cosineSimilarity(
  a: number[],
  b: number[],
): number {
  if (a.length !== b.length || a.length === 0) {
    throw new Error('Incompatible embedding dimensions');
  }

  const dotProduct = a.reduce(
    (sum, value, index) => sum + value * b[index],
    0,
  );

  const magnitudeA = Math.sqrt(
    a.reduce((sum, value) => sum + value ** 2, 0),
  );

  const magnitudeB = Math.sqrt(
    b.reduce((sum, value) => sum + value ** 2, 0),
  );

  if (magnitudeA === 0 || magnitudeB === 0) {
    throw new Error('Cannot compare zero vectors');
  }

  return dotProduct / (magnitudeA * magnitudeB);
}