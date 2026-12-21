import { describe, expect, it } from 'vitest';
import {
  draftCandidateLimit,
  type TransferAnalysisDraft,
} from './transfer-analysis-draft.dto.js';
import {
  decodeTransferAnalysisDraft,
  InvalidTransferAnalysisDraftError,
  parseTransferAnalysisDraft,
  type DraftCriteria,
} from './transfer-analysis-draft.validation.js';

const criteria: DraftCriteria = { recommendationCount: 2, positions: null };

function candidate(
  playerId: string,
  overrides: Record<string, unknown> = {},
): TransferAnalysisDraft['candidates'][number] {
  return {
    playerId,
    role: { position: 'centre_back', description: 'Covers the right channel.' },
    relevantMetrics: ['interceptions.per90', 'passAccuracy'],
    explanation: 'Intercepts often over 900 minutes.',
    strengths: ['Interceptions'],
    risks: [],
    uncertainties: ['Ten matches only'],
    ...overrides,
  };
}

const candidates = (count: number) =>
  Array.from({ length: count }, (_, index) => candidate(`p_${index}`));

function validDraft(
  overrides: Partial<TransferAnalysisDraft> = {},
): TransferAnalysisDraft {
  return {
    executiveSummary: 'The club relies on two centre-backs.',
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
        evidence: [
          { kind: 'position_usage', position: 'centre_back' },
          { kind: 'player_metric', playerId: 'p_own', metric: 'tackles.per90' },
        ],
      },
    ],
    candidates: candidates(2),
    shortfallReason: null,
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

  it('accepts a draft without candidates that explains itself', () => {
    const draft = validDraft({
      tacticalAssessment: {
        status: 'insufficient_evidence',
        summary: 'No ingested matches.',
        characteristics: [],
        limitations: [],
      },
      squadNeeds: [],
      candidates: [],
      shortfallReason: 'Nothing to base a need on.',
      missingEvidence: ['Ingested matches of the club'],
    });

    expect(parseTransferAnalysisDraft(draft, criteria)).toEqual(draft);
  });

  it('does not judge authenticity: unknown but well-formed ids pass', () => {
    expect(() =>
      parseTransferAnalysisDraft(
        validDraft({
          candidates: [candidate('never-returned'), candidate('p_2')],
        }),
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
    [['candidates', 0, 'role', 'position'], 'libero'],
    [['executiveSummary'], '  '],
    [['executiveSummary'], 'x'.repeat(4_001)],
    [['candidates', 0, 'explanation'], 42],
    [['candidates', 0, 'playerId'], ''],
    [['candidates', 0, 'playerId'], 'x'.repeat(101)],
    [['candidates', 0, 'playerId'], 'p_1\n'],
    [['candidates', 0, 'playerId'], 12],
    [['candidates', 0, 'strengths'], []],
    [['candidates', 0, 'risks'], Array(31).fill('risk')],
    [['candidates', 0, 'uncertainties'], null],
    [['candidates', 0, 'relevantMetrics'], []],
    [['candidates', 0, 'relevantMetrics'], Array(16).fill('goals.per90')],
    [['candidates', 0, 'relevantMetrics'], ['marketValue']],
    [['candidates', 0, 'relevantMetrics'], ['__proto__']],
    [['candidates'], {}],
    [['missingEvidence'], 'none'],
    [['shortfallReason'], ''],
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
    const draft = validDraft({ executiveSummary: '' });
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

  describe('fields only the application may supply', () => {
    it.each([
      [['outcome'], 'recommendations'],
      [['dataCoverage'], { targetClubMatches: 38 }],
      [['tacticalAssessment', 'formations'], []],
      [['candidates', 0, 'suitability'], { score: 99 }],
      [['candidates', 0, 'score'], 99],
      [['candidates', 0, 'rank'], 1],
      [['candidates', 0, 'name'], 'Somebody'],
      [['candidates', 0, 'evidenceConfidence'], { level: 'high' }],
      [['candidates', 0, 'statistics'], [{ metric: 'goals.per90', value: 2 }]],
      [['candidates', 0, 'role', 'weight'], 0.9],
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

  describe('candidates and needs', () => {
    it('rejects duplicate candidates', () => {
      expect(
        issuesOf(
          validDraft({ candidates: [candidate('p_1'), candidate('p_1')] }),
        ),
      ).toEqual(['candidates has duplicate playerId: p_1']);
    });

    it('rejects duplicate needs and duplicate relevant metrics', () => {
      const { squadNeeds } = validDraft();

      expect(
        issuesOf(
          validDraft({
            squadNeeds: [...squadNeeds, ...squadNeeds],
            candidates: [
              candidate('p_1', {
                relevantMetrics: ['goals.per90', 'goals.per90'],
              }),
              candidate('p_2'),
            ],
          }),
        ),
      ).toEqual([
        'candidates[0].relevantMetrics has duplicate metric: goals.per90',
        'squadNeeds has duplicate position: centre_back',
      ]);
    });

    it('rejects a role that is not an identified need', () => {
      const role = { position: 'striker', description: 'Presses.' };

      expect(
        issuesOf(
          validDraft({
            candidates: [candidate('p_1', { role }), candidate('p_2')],
          }),
        ),
      ).toEqual([
        'candidates[0].role.position "striker" is not an identified squad need',
      ]);
    });

    it('rejects needs and roles outside the requested positions', () => {
      expect(
        issuesOf(validDraft(), {
          recommendationCount: 2,
          positions: ['striker'],
        }),
      ).toEqual([
        'squadNeeds[0].position "centre_back" is outside the requested positions',
        'candidates[0].role.position "centre_back" is outside the requested positions',
        'candidates[1].role.position "centre_back" is outside the requested positions',
      ]);
    });
  });

  describe('candidate limit and shortfall', () => {
    it.each([
      [1, 2],
      [3, 6],
      [10, 20],
      [15, 20],
    ])('allows for %i recommendations up to %i candidates', (count, limit) => {
      const request = { recommendationCount: count, positions: null };

      expect(draftCandidateLimit(count)).toBe(limit);
      expect(
        parseTransferAnalysisDraft(
          validDraft({ candidates: candidates(limit) }),
          request,
        ).candidates,
      ).toHaveLength(limit);
      expect(
        issuesOf(validDraft({ candidates: candidates(limit + 1) }), request),
      ).toEqual([`candidates must contain from 0 to ${limit} entries`]);
    });

    it('rejects an oversized draft across several positions, without truncating it', () => {
      // 4 recommendations across centre-back and striker allow 8 in total,
      // not 8 per position.
      const request: DraftCriteria = {
        recommendationCount: 4,
        positions: ['centre_back', 'striker'],
      };
      const strikers = Array.from({ length: 5 }, (_, index) =>
        candidate(`p_st_${index}`, {
          role: { position: 'striker', description: 'Leads the line.' },
        }),
      );
      const squadNeeds = [
        ...validDraft().squadNeeds,
        {
          ...validDraft().squadNeeds[0],
          position: 'striker' as const,
          evidence: [
            { kind: 'position_usage' as const, position: 'striker' as const },
          ],
        },
      ];

      expect(
        parseTransferAnalysisDraft(
          validDraft({
            squadNeeds,
            candidates: [...candidates(3), ...strikers],
          }),
          request,
        ).candidates,
      ).toHaveLength(8);
      expect(
        issuesOf(
          validDraft({
            squadNeeds,
            candidates: [...candidates(4), ...strikers],
          }),
          request,
        ),
      ).toEqual(['candidates must contain from 0 to 8 entries']);
    });

    it('requires a shortfall reason below the requested count', () => {
      expect(issuesOf(validDraft({ candidates: candidates(1) }))).toEqual([
        'shortfallReason must explain why only 1 candidates are proposed for 2 requested recommendations',
      ]);
    });

    it.each([
      ['exactly', 2],
      ['more than', 3],
    ])(
      'normalises a shortfall reason to null when %s the requested count is proposed',
      (_, count) => {
        const draft = parseTransferAnalysisDraft(
          validDraft({
            candidates: candidates(count),
            shortfallReason: 'Could not find more.',
          }),
          criteria,
        );

        expect(draft.shortfallReason).toBeNull();
        expect(draft.candidates).toHaveLength(count);
      },
    );

    it.each([[''], ['   '], [42], [{}], [['reason']], ['x'.repeat(4_001)]])(
      'still rejects a malformed shortfall reason (%j) when enough candidates are proposed',
      (value) => {
        expect(
          issuesOf(validDraft({ shortfallReason: value as never })),
        ).toEqual([
          'shortfallReason must be a non-empty string of at most 4000 characters',
        ]);
      },
    );

    it('rejects a malformed shortfall reason below the requested count', () => {
      expect(
        issuesOf(
          validDraft({
            candidates: candidates(1),
            shortfallReason: 7 as never,
          }),
        ),
      ).toEqual([
        'shortfallReason must be a non-empty string of at most 4000 characters',
      ]);
    });

    it('keeps a shortfall reason below the requested count', () => {
      expect(
        parseTransferAnalysisDraft(
          validDraft({
            candidates: candidates(1),
            shortfallReason: 'Only one fits.',
          }),
          criteria,
        ).shortfallReason,
      ).toBe('Only one fits.');
    });

    it('requires missing evidence when nothing is proposed', () => {
      expect(
        issuesOf(validDraft({ candidates: [], shortfallReason: 'None fit.' })),
      ).toEqual([
        'missingEvidence must not be empty when no candidate is proposed',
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
    executiveSummary:
      'Only two matches of the club are ingested, too few to judge its needs.',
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
    candidates: [],
    shortfallReason: 'Too few ingested matches to identify a need.',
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
