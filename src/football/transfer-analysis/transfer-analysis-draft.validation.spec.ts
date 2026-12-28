import { describe, expect, it } from 'vitest';
import type { TransferAnalysisDraft } from './transfer-analysis-draft.dto.js';
import {
  decodeTransferAnalysisDraft,
  InvalidTransferAnalysisDraftError,
  parseTransferAnalysisDraft,
  type DraftCriteria,
} from './transfer-analysis-draft.validation.js';

const criteria: DraftCriteria = { positions: null };

function validDraft(
  overrides: Partial<TransferAnalysisDraft> = {},
): TransferAnalysisDraft {
  return {
    tacticalAssessment: {
      status: 'assessed',
      summary: 'Possession side in a back four.',
      characteristics: [
        {
          statement: 'Passes accurately.',
          evidence: [
            {
              kind: 'team_metric',
              metric: 'passing.passAccuracy',
              measure: 'value',
            },
            { kind: 'formation', formation: '4-2-3-1' },
          ],
        },
      ],
      limitations: [
        {
          statement: 'Progresses the ball rarely.',
          evidence: [
            {
              kind: 'team_metric',
              metric: 'passing.progressivePasses',
              measure: 'per_match',
            },
          ],
        },
      ],
    },
    squadNeeds: [
      {
        position: 'centre_back',
        priority: 'high',
        rationale: 'Two players made every start.',
        roleDescription: 'Covers the right channel.',
        evidence: [
          { kind: 'position_usage', position: 'centre_back' },
          { kind: 'player_metric', playerId: 'p_own', metric: 'tackles.per90' },
        ],
      },
    ],
    missingEvidence: [],
    ...overrides,
  };
}

/** A valid draft with one value, at a path, replaced or added. */
function withValue(path: (string | number)[], value: unknown): unknown {
  const draft = structuredClone(validDraft());
  let target = draft as unknown as Record<string | number, unknown>;

  for (const key of path.slice(0, -1)) {
    target = target[key] as Record<string | number, unknown>;
  }

  target[path.at(-1)!] = value;

  return draft;
}

function issuesOf(
  input: unknown,
  request: DraftCriteria = criteria,
): readonly string[] {
  try {
    parseTransferAnalysisDraft(input, request);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidTransferAnalysisDraftError);
    return (error as InvalidTransferAnalysisDraftError).issues;
  }

  throw new Error('Expected the draft to be rejected');
}

const EVIDENCE = [
  'tacticalAssessment',
  'characteristics',
  0,
  'evidence',
  0,
] as const;

describe('parseTransferAnalysisDraft', () => {
  it('accepts a valid draft unchanged', () => {
    expect(parseTransferAnalysisDraft(validDraft(), criteria)).toEqual(
      validDraft(),
    );
  });

  it('accepts a draft without a need that names what is missing', () => {
    const draft = validDraft({
      tacticalAssessment: {
        status: 'insufficient_evidence',
        summary: 'No ingested matches.',
        characteristics: [],
        limitations: [],
      },
      squadNeeds: [],
      missingEvidence: ['Ingested matches of the club'],
    });

    expect(parseTransferAnalysisDraft(draft, criteria)).toEqual(draft);
  });

  it('does not judge authenticity: unknown but well-formed ids pass', () => {
    expect(() =>
      parseTransferAnalysisDraft(
        withValue(['squadNeeds', 0, 'evidence', 1, 'playerId'], 'never-seen'),
        criteria,
      ),
    ).not.toThrow();
  });

  it.each([null, undefined, [], 'text', 7])('rejects %j', (input) => {
    expect(issuesOf(input)).toEqual(['draft must be an object']);
  });

  it.each(Object.keys(validDraft()))('requires %s', (field) => {
    const draft: Record<string, unknown> = { ...validDraft() };
    delete draft[field];

    expect(issuesOf(draft)).toEqual([`draft is missing fields: ${field}`]);
  });

  it.each([
    [['tacticalAssessment', 'status'], 'good'],
    [['squadNeeds', 0, 'priority'], 'urgent'],
    [['squadNeeds', 0, 'position'], 'sweeper'],
    [['squadNeeds', 0, 'position'], 'unknown'],
    [['squadNeeds', 0, 'roleDescription'], '  '],
    [['squadNeeds', 0, 'roleDescription'], 'x'.repeat(4_001)],
    [['squadNeeds', 0, 'rationale'], 42],
    [['squadNeeds', 0, 'evidence', 1, 'playerId'], 'x'.repeat(101)],
    [['squadNeeds', 0, 'evidence', 1, 'playerId'], 'p_1\n'],
    [['squadNeeds', 0, 'evidence', 1, 'metric'], '__proto__'],
    [['squadNeeds'], {}],
    [['missingEvidence'], 'none'],
    [['squadNeeds', 0, 'evidence'], []],
    [
      ['squadNeeds', 0, 'evidence'],
      Array(21).fill({ kind: 'formation', formation: '4-4-2' }),
    ],
    [['tacticalAssessment', 'characteristics'], []],
  ] as [(string | number)[], unknown][])(
    'rejects an invalid value at %j',
    (path, value) => {
      const issues = issuesOf(withValue(path, value));
      const [field] = path;

      expect(issues.some((issue) => issue.startsWith(String(field)))).toBe(
        true,
      );
    },
  );

  it('reports several problems at once', () => {
    const draft = validDraft();
    draft.squadNeeds[0].roleDescription = '';
    draft.squadNeeds[0].rationale = '';

    expect(issuesOf(draft)).toHaveLength(2);
  });

  describe('evidence references', () => {
    it.each([
      [{ kind: 'scouting_report', text: 'Great' }],
      [{ kind: 'team_metric', metric: 'passing.flair', measure: 'value' }],
      [{ kind: 'team_metric', metric: 'passAccuracy', measure: 'value' }],
      [
        {
          kind: 'team_metric',
          metric: 'passing.passAccuracy',
          measure: 'median',
        },
      ],
      // passAccuracy is not summed; progressivePasses is.
      [
        {
          kind: 'team_metric',
          metric: 'passing.passAccuracy',
          measure: 'total',
        },
      ],
      [
        {
          kind: 'team_metric',
          metric: 'passing.progressivePasses',
          measure: 'value',
        },
      ],
      [{ kind: 'team_metric', metric: 'passing.passAccuracy' }],
      [{ kind: 'formation', formation: '' }],
      [{ kind: 'position_usage', position: 'sweeper' }],
      [{ kind: 'player_metric', playerId: 'p_1', metric: 'goals' }],
      [{ kind: 'player_metric', playerId: '', metric: 'goals.per90' }],
      [null],
      ['passing.passAccuracy'],
    ])('rejects %j', (reference) => {
      expect(issuesOf(withValue([...EVIDENCE], reference))).not.toEqual([]);
    });

    it('accepts unknown as an observed position usage', () => {
      expect(() =>
        parseTransferAnalysisDraft(
          withValue([...EVIDENCE], {
            kind: 'position_usage',
            position: 'unknown',
          }),
          criteria,
        ),
      ).not.toThrow();
    });
  });

  describe('fields the club analysis may not supply', () => {
    it.each([
      [['outcome'], 'recommendations'],
      [['dataCoverage'], { targetClubMatches: 38 }],
      [['tacticalAssessment', 'formations'], []],
      [['executiveSummary'], 'Sign somebody.'],
      [['candidates'], [{ playerId: 'p_1' }]],
      [['shortfallReason'], 'Nobody fits.'],
      [['squadNeeds', 0, 'candidates'], ['p_1']],
      [['squadNeeds', 0, 'suitability'], { score: 99 }],
      [[...EVIDENCE, 'value'], 91.2],
      [['squadNeeds', 0, 'evidence', 1, 'coverage'], { matchesWithData: 30 }],
    ] as [(string | number)[], unknown][])('rejects %j', (path, value) => {
      const issues = issuesOf(withValue(path, value));

      expect(issues).toContainEqual(
        expect.stringMatching(
          new RegExp(`has unsupported fields: ${String(path.at(-1))}$`),
        ),
      );
    });
  });

  describe('needs', () => {
    it('rejects duplicate needs', () => {
      const { squadNeeds } = validDraft();

      expect(
        issuesOf(validDraft({ squadNeeds: [...squadNeeds, ...squadNeeds] })),
      ).toEqual(['squadNeeds has duplicate position: centre_back']);
    });

    it('rejects needs outside the requested positions', () => {
      expect(issuesOf(validDraft(), { positions: ['striker'] })).toEqual([
        'squadNeeds[0].position "centre_back" is outside the requested positions',
      ]);
    });

    it('requires missing evidence when no need is identified', () => {
      expect(issuesOf(validDraft({ squadNeeds: [] }))).toEqual([
        expect.stringMatching(/^missingEvidence must not be empty/),
      ]);
    });
  });
});

describe('decodeTransferAnalysisDraft', () => {
  it('decodes and validates JSON', () => {
    expect(
      decodeTransferAnalysisDraft(
        ` ${JSON.stringify(validDraft())}\n`,
        criteria,
      ),
    ).toEqual(validDraft());
  });

  it.each([
    '',
    'I could not decide.',
    JSON.stringify(validDraft()).slice(0, -5),
    `\`\`\`json\n${JSON.stringify(validDraft())}\n\`\`\``,
  ])('rejects text that is not bare JSON', (response) => {
    expect(() => decodeTransferAnalysisDraft(response, criteria)).toThrow(
      'Invalid transfer analysis draft: draft is not valid JSON',
    );
  });

  it('rejects valid JSON that is not a draft', () => {
    expect(() => decodeTransferAnalysisDraft('null', criteria)).toThrow(
      InvalidTransferAnalysisDraftError,
    );
  });

  it('rejects an injected __proto__ field', () => {
    const json = JSON.stringify(validDraft()).replace(
      '{',
      '{"__proto__":{"score":1},',
    );

    expect(() => decodeTransferAnalysisDraft(json, criteria)).toThrow(
      'draft has unsupported fields: __proto__',
    );
  });
});

/*
 * Regression: the first live transfer analysis returned its tactical
 * limitations as plain strings, the shape of missingEvidence, and failed with
 * "tacticalAssessment.limitations[0] must be an object; ...[1] must be an
 * object". The validation must keep rejecting that, and accept the same
 * content once each limitation is an observation with evidence.
 */
describe('tactical limitations returned as strings (first live run)', () => {
  const limitedCoverage = {
    tacticalAssessment: {
      status: 'insufficient_evidence',
      summary: 'Two matches in a 4-2-3-1; not enough to characterise its play.',
      characteristics: [],
      limitations: [
        'Only two matches ingested',
        'No pressing metrics reported',
      ],
    },
    squadNeeds: [],
    missingEvidence: ['Further matches of the club this season'],
  };

  it('rejects the malformed live response with the reported issues', () => {
    const response = JSON.stringify(limitedCoverage);

    expect(() => decodeTransferAnalysisDraft(response, criteria)).toThrow(
      'Invalid transfer analysis draft: tacticalAssessment.limitations[0] must be an object; tacticalAssessment.limitations[1] must be an object',
    );
    expect(issuesOf(limitedCoverage)).toEqual([
      'tacticalAssessment.limitations[0] must be an object',
      'tacticalAssessment.limitations[1] must be an object',
    ]);
  });

  it('rejects a limitation without evidence', () => {
    expect(
      issuesOf(
        withValue(['tacticalAssessment', 'limitations', 0], {
          statement: 'Progresses the ball rarely.',
          evidence: [],
        }),
      ),
    ).toEqual([
      expect.stringMatching(/^tacticalAssessment\.limitations\[0\]\.evidence /),
    ]);
  });

  it('accepts the coverage gaps moved to missingEvidence', () => {
    const corrected = {
      ...limitedCoverage,
      tacticalAssessment: {
        ...limitedCoverage.tacticalAssessment,
        limitations: [],
      },
      missingEvidence: [
        ...limitedCoverage.tacticalAssessment.limitations,
        ...limitedCoverage.missingEvidence,
      ],
    };

    expect(
      decodeTransferAnalysisDraft(JSON.stringify(corrected), criteria),
    ).toEqual(corrected);
  });

  it('accepts limitations given as evidence-backed observations', () => {
    const corrected = {
      ...limitedCoverage,
      tacticalAssessment: {
        ...limitedCoverage.tacticalAssessment,
        limitations: [
          {
            statement: 'Created few chances in the two observed matches.',
            evidence: [
              {
                kind: 'team_metric',
                metric: 'creation.chancesCreated',
                measure: 'per_match',
              },
            ],
          },
        ],
      },
    };

    expect(parseTransferAnalysisDraft(corrected, criteria)).toEqual(corrected);
  });
});
