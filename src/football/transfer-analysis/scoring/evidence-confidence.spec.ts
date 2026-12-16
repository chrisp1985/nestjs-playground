import { describe, expect, it } from 'vitest';
import {
  calculateEvidenceConfidence,
  EVIDENCE_CONFIDENCE_THRESHOLDS,
  InvalidConfidenceThresholdsError,
  relevantMetricCoverage,
  type RelevantMetricCoverage,
} from './evidence-confidence.js';

/** Two equally weighted metrics, each based on `matchesBasedOn`. */
function metrics(
  matchesBasedOn: number,
  scored = true,
): RelevantMetricCoverage[] {
  return [
    { metric: 'interceptions.per90', weight: 0.5, matchesBasedOn, scored },
    { metric: 'clearances.per90', weight: 0.5, matchesBasedOn, scored },
  ];
}

/** Volume only: every metric based on every appearance. */
function levelFor(matches: number, minutes: number | null) {
  return calculateEvidenceConfidence({
    matches,
    minutes,
    metrics: metrics(matches),
  });
}

describe('calculateEvidenceConfidence', () => {
  it('uses the provisional thresholds by default', () => {
    expect(EVIDENCE_CONFIDENCE_THRESHOLDS).toEqual({
      version: '0.1.0',
      volume: {
        high: { matches: 15, minutes: 900 },
        medium: { matches: 5, minutes: 450 },
      },
      metricCoverage: { high: 0.8, medium: 0.5 },
    });
  });

  it.each([
    [15, 900, 'high'],
    [38, 3420, 'high'],
    [14, 1260, 'medium'],
    [15, 899, 'medium'],
    [5, 450, 'medium'],
    [4, 450, 'low'],
    [5, 449, 'low'],
    [0, 0, 'low'],
  ] as const)(
    '%d matches and %d minutes give %s volume',
    (matches, minutes, level) => {
      const result = levelFor(matches, minutes);

      expect(result.volumeLevel).toBe(level);
      expect(result.level).toBe(level);
    },
  );

  it('never meets a minutes threshold with unreported minutes', () => {
    const result = levelFor(30, null);

    expect(result).toMatchObject({
      level: 'low',
      volumeLevel: 'low',
      minutes: null,
    });
    expect(result.rationale[0]).toContain('no reported minutes');
  });

  it('does not let playing time conceal missing performance evidence', () => {
    // High volume, but the metrics rest on 8 of 20 appearances.
    const result = calculateEvidenceConfidence({
      matches: 20,
      minutes: 1800,
      metrics: metrics(8),
    });

    expect(result).toMatchObject({
      level: 'low',
      volumeLevel: 'high',
      metricCoverage: 0.4,
      coverageLevel: 'low',
    });
    expect(result.rationale).toContain('Limited to low by metric coverage.');
  });

  it('caps confidence at medium for partial metric coverage', () => {
    expect(
      calculateEvidenceConfidence({
        matches: 20,
        minutes: 1800,
        metrics: metrics(12),
      }),
    ).toMatchObject({ level: 'medium', metricCoverage: 0.6 });
  });

  it('counts an unscored metric as no coverage', () => {
    const input = {
      matches: 20,
      minutes: 1800,
      metrics: [
        {
          metric: 'interceptions.per90',
          weight: 0.5,
          matchesBasedOn: 20,
          scored: true,
        },
        // Reported in 20 matches but not scored: no coverage.
        {
          metric: 'clearances.per90',
          weight: 0.5,
          matchesBasedOn: 20,
          scored: false,
        },
      ],
    };
    const result = calculateEvidenceConfidence(input);

    expect(relevantMetricCoverage(input)).toBe(0.5);
    expect(result).toMatchObject({ level: 'medium', coverageLevel: 'medium' });
    expect(result.rationale).toContain(
      'Metrics without sufficient evidence: clearances.per90.',
    );
  });

  it('weights coverage by metric weight and caps it at the appearances', () => {
    expect(
      relevantMetricCoverage({
        matches: 10,
        minutes: 900,
        metrics: [
          { metric: 'a', weight: 0.75, matchesBasedOn: 12, scored: true },
          { metric: 'b', weight: 0.25, matchesBasedOn: 2, scored: true },
        ],
      }),
    ).toBe(0.8);
    expect(
      relevantMetricCoverage({ matches: 0, minutes: 0, metrics: metrics(0) }),
    ).toBe(0);
    expect(
      relevantMetricCoverage({ matches: 5, minutes: 450, metrics: [] }),
    ).toBe(0);
  });

  it('accepts configurable thresholds and states their version', () => {
    const result = calculateEvidenceConfidence(
      { matches: 6, minutes: 540, metrics: metrics(6) },
      {
        version: 'test',
        volume: {
          high: { matches: 6, minutes: 540 },
          medium: { matches: 3, minutes: 270 },
        },
        metricCoverage: { high: 0.9, medium: 0.5 },
      },
    );

    expect(result).toMatchObject({ level: 'high', thresholdsVersion: 'test' });
    expect(result.rationale.at(-1)).toBe(
      'Thresholds are provisional heuristics (version test).',
    );
  });

  it('rejects inconsistent thresholds', () => {
    expect(() =>
      calculateEvidenceConfidence(
        { matches: 6, minutes: 540, metrics: metrics(6) },
        {
          version: 'bad',
          volume: {
            high: { matches: 4, minutes: 900 },
            medium: { matches: 5, minutes: 450 },
          },
          metricCoverage: { high: 0.4, medium: 0.5 },
        },
      ),
    ).toThrow(InvalidConfidenceThresholdsError);
  });

  it('is deterministic', () => {
    const input = { matches: 9, minutes: 700, metrics: metrics(7) };

    expect(calculateEvidenceConfidence(input)).toEqual(
      calculateEvidenceConfidence(structuredClone(input)),
    );
  });
});
