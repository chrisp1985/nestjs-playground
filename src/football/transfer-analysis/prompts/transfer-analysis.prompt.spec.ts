import { describe, expect, it } from 'vitest';
import { TRANSFER_ASSESSMENT_TOOLS } from '../../../agent/agent-tool-sets.js';
import { TransferCandidateSearchTool } from '../../../agent/tools/football/transfer-candidate-search.tool.js';
import {
  CANDIDATE_METRIC_IDS,
  findCandidateMetric,
} from '../../recruitment/candidate-metrics.js';
import type { TransferCandidateService } from '../../recruitment/transfer-candidate.service.js';
import { UNSUPPORTED_POSITIONS } from '../scoring/suitability-profiles.js';
import {
  DRAFT_CANDIDATE_LIMITS,
  draftCandidateLimit,
  type TransferAnalysisDraft,
} from '../transfer-analysis-draft.dto.js';
import type { TransferAnalysisCriteria } from '../transfer-analysis.dto.js';
import { parseTransferAnalysisDraft } from '../transfer-analysis-draft.validation.js';
import {
  teamMetricMethod,
  validateTransferAnalysisRequest,
} from '../transfer-analysis.validation.js';
import {
  TRANSFER_ANALYSIS_SYSTEM_PROMPT as PROMPT,
  transferAnalysisUserPrompt,
} from './transfer-analysis.prompt.js';

/** The example drafts, read back from the prompt text as the LLM sees them. */
function exampleDrafts(): TransferAnalysisDraft[] {
  const drafts: TransferAnalysisDraft[] = [];
  let start = PROMPT.indexOf('\n{\n');

  while (start !== -1) {
    const end = PROMPT.indexOf('\n}\n', start);

    drafts.push(JSON.parse(PROMPT.slice(start, end + 2)));
    start = PROMPT.indexOf('\n{\n', end);
  }

  return drafts;
}

/** The main output shape: the first example. */
function outputShape(): TransferAnalysisDraft {
  return exampleDrafts()[0];
}

/** The example for a club with very limited match coverage. */
function insufficientEvidenceShape(): TransferAnalysisDraft {
  return exampleDrafts()[1];
}

const ANY_CRITERIA = { recommendationCount: 1, positions: null };

function keysOf(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) {
    return [];
  }

  return Object.entries(value).flatMap(([key, item]) => [
    ...(Array.isArray(value) ? [] : [key]),
    ...keysOf(item),
  ]);
}

describe('TRANSFER_ANALYSIS_SYSTEM_PROMPT', () => {
  it('names every tool of the workflow', () => {
    for (const tool of TRANSFER_ASSESSMENT_TOOLS) {
      expect(PROMPT).toContain(tool);
    }
  });

  it('explains every request criterion', () => {
    const criteria = validateTransferAnalysisRequest({
      clubId: 'club-1',
      season: '2026/2027',
      recommendationCount: 3,
    });

    for (const field of Object.keys(criteria)) {
      expect(PROMPT).toContain(`\n- ${field}: `);
    }
  });

  it('refers to candidate search arguments that exist', () => {
    const { definition } = new TransferCandidateSearchTool(
      {} as TransferCandidateService,
    );

    for (const argument of ['leagueIds', 'excludeClubId']) {
      expect(PROMPT).toContain(argument);
      expect(definition.input_schema.properties).toHaveProperty(argument);
    }
  });

  it('rules out candidates in positions that cannot be scored', () => {
    for (const position of Object.keys(UNSUPPORTED_POSITIONS)) {
      expect(PROMPT).toContain(`Propose no ${position} candidate.`);
    }
  });

  it('states the draft candidate limits', () => {
    const { perRequestedRecommendation, maxCandidates } =
      DRAFT_CANDIDATE_LIMITS;

    expect(PROMPT.replace(/\s+/g, ' ')).toContain(
      `at most ${perRequestedRecommendation} times as many candidates, and never more than ${maxCandidates}.`,
    );
  });

  it('states that the candidate limit is global, not per position', () => {
    const text = PROMPT.replace(/\s+/g, ' ');

    expect(text).toContain(
      'recommendationCount: how many final recommendations are wanted, in total across all requested positions.',
    );
    expect(text).toContain(
      'The user message states the maximum candidate count. It is one global limit on the whole candidates list: all requested positions combined, reserves included. It is not a limit per position.',
    );
  });

  it('asks for the candidate count to be checked before returning', () => {
    expect(PROMPT.replace(/\s+/g, ' ')).toContain(
      'Before you return your final draft, count every entry in candidates',
    );
  });

  it('shows exactly two example drafts', () => {
    expect(exampleDrafts()).toHaveLength(2);
  });

  it('shows example drafts that the draft validation accepts', () => {
    for (const draft of exampleDrafts()) {
      expect(() =>
        parseTransferAnalysisDraft(draft, ANY_CRITERIA),
      ).not.toThrow();
    }
  });

  it('distinguishes tactical limitations from missing evidence', () => {
    const text = PROMPT.replace(/\s+/g, ' ');

    expect(text).toContain(
      'characteristics and limitations: lists of observation objects, each with a statement and at least one evidence reference',
    );
    expect(text).toContain('Never a bare string.');
    expect(text).toContain(
      'missingEvidence: a list of plain strings naming evidence that was needed but not available',
    );
    expect(text).toContain('belongs here, never in limitations.');
  });

  it('explains how to report very limited match coverage', () => {
    const text = PROMPT.replace(/\s+/g, ' ');

    expect(text).toContain('When match coverage is very limited');
    expect(text).toContain(
      'leave characteristics, limitations, squadNeeds and candidates all empty',
    );
  });

  it('leaves the metric catalogue to the tool definitions', () => {
    // Ids such as `starts` are also ordinary words; dotted ids are not.
    const named = CANDIDATE_METRIC_IDS.filter(
      (id) => id.includes('.') && PROMPT.includes(id),
    );

    expect(named.length).toBeLessThanOrEqual(3);
  });

  it('has no unresolved interpolation', () => {
    expect(PROMPT).not.toMatch(/undefined|\[object Object\]|\$\{/);
  });

  describe('output shape', () => {
    it('asks for no field that the application must supply', () => {
      const keys = keysOf(outputShape());

      for (const field of [
        'outcome',
        'criteria',
        'rank',
        'name',
        'suitability',
        'score',
        'breakdown',
        'weight',
        'profileId',
        'evidenceConfidence',
        'level',
        'statistics',
        'value',
        'coverage',
        'mostRecentObservedClub',
        'observedPositions',
        'formations',
        'dataCoverage',
      ]) {
        expect(keys).not.toContain(field);
      }
    });

    it('shows every evidence kind, with valid metric references', () => {
      const shape = outputShape();
      const evidence = [
        ...shape.tacticalAssessment.characteristics,
        ...shape.tacticalAssessment.limitations,
        ...shape.squadNeeds,
      ].flatMap((item) => item.evidence);

      expect(
        [...new Set(evidence.map((item) => item.kind))].toSorted(),
      ).toEqual([
        'formation',
        'player_metric',
        'position_usage',
        'team_metric',
      ]);

      for (const item of evidence) {
        if (item.kind === 'team_metric') {
          const method = teamMetricMethod(item.metric);

          expect(method).not.toBeNull();
          expect(item.measure === 'value').toBe(method !== 'sum');
        } else if (item.kind === 'player_metric') {
          expect(findCandidateMetric(item.metric)).toBeDefined();
        }
      }
    });

    it('shows a non-empty list of limitations as observation objects', () => {
      const { limitations } = outputShape().tacticalAssessment;

      expect(limitations.length).toBeGreaterThan(0);

      for (const limitation of limitations) {
        expect(Object.keys(limitation).toSorted()).toEqual([
          'evidence',
          'statement',
        ]);
        expect(typeof limitation.statement).toBe('string');
        expect(limitation.evidence.length).toBeGreaterThan(0);
      }
    });

    it('shows missing evidence as strings', () => {
      for (const draft of exampleDrafts()) {
        expect(Array.isArray(draft.missingEvidence)).toBe(true);

        for (const entry of draft.missingEvidence) {
          expect(typeof entry).toBe('string');
        }
      }
    });

    it('proposes a candidate only for an identified need', () => {
      const { candidates, squadNeeds } = outputShape();
      const needs = squadNeeds.map((need) => need.position);

      for (const candidate of candidates) {
        expect(needs).toContain(candidate.role.position);
        expect(
          candidate.relevantMetrics.every((id) => findCandidateMetric(id)),
        ).toBe(true);
      }
    });
  });

  describe('insufficient-evidence example', () => {
    it('reports insufficient evidence without inventing conclusions', () => {
      const draft = insufficientEvidenceShape();

      expect(draft.tacticalAssessment).toMatchObject({
        status: 'insufficient_evidence',
        characteristics: [],
        limitations: [],
      });
      expect(draft.squadNeeds).toEqual([]);
      expect(draft.candidates).toEqual([]);
    });

    it('explains the shortfall and lists the missing evidence', () => {
      const draft = insufficientEvidenceShape();

      expect(typeof draft.shortfallReason).toBe('string');
      expect(draft.missingEvidence.length).toBeGreaterThan(0);
    });

    it('is accepted for any requested recommendation count', () => {
      for (const recommendationCount of [1, 3, 10]) {
        expect(() =>
          parseTransferAnalysisDraft(insufficientEvidenceShape(), {
            recommendationCount,
            positions: ['centre_back'],
          }),
        ).not.toThrow();
      }
    });
  });
});

describe('transferAnalysisUserPrompt', () => {
  const BASE: TransferAnalysisCriteria = {
    clubId: 'club-1',
    season: '2026/2027',
    leagueId: null,
    recruitmentLeagueIds: null,
    recommendationCount: 4,
    positions: null,
  };

  function maximumLine(prompt: string): string {
    const line = prompt
      .split('\n')
      .find((item) => item.startsWith('Maximum candidates: '));

    expect(line).toBeDefined();
    return line!;
  }

  it('carries the criteria as JSON and the tool call budget', () => {
    const criteria = { ...BASE, positions: ['striker' as const] };
    const prompt = transferAnalysisUserPrompt(criteria, 23);

    expect(JSON.parse(prompt.split('\n\n')[0].slice(10))).toEqual(criteria);
    expect(prompt.split('\n').at(-1)).toBe('Tool call budget: 23');
    expect(prompt).not.toMatch(/undefined|NaN|\[object Object\]/);
  });

  it('states the limit for a single requested position', () => {
    const line = maximumLine(
      transferAnalysisUserPrompt(
        { ...BASE, recommendationCount: 3, positions: ['centre_back'] },
        10,
      ),
    );

    expect(line).toBe(
      'Maximum candidates: 6 in total, across the requested position, reserves included. This is not a per-position limit. Count the candidates list before returning it.',
    );
  });

  it('states one combined limit for several requested positions', () => {
    // The reported failure: 4 recommendations across two positions.
    const line = maximumLine(
      transferAnalysisUserPrompt(
        { ...BASE, positions: ['centre_back', 'striker'] },
        10,
      ),
    );

    expect(draftCandidateLimit(4)).toBe(8);
    expect(line).toBe(
      'Maximum candidates: 8 in total, across all 2 requested positions combined, reserves included. This is not a per-position limit. Count the candidates list before returning it.',
    );
  });

  it('states the limit for unrestricted positions', () => {
    const line = maximumLine(transferAnalysisUserPrompt(BASE, 10));

    expect(line).toBe(
      'Maximum candidates: 8 in total, across all positions combined, reserves included. This is not a per-position limit. Count the candidates list before returning it.',
    );
  });

  it.each([1, 3, 10, 15])(
    'uses draftCandidateLimit for %i recommendations',
    (recommendationCount) => {
      const line = maximumLine(
        transferAnalysisUserPrompt(
          {
            ...BASE,
            recommendationCount,
            positions: ['centre_back', 'striker'],
          },
          10,
        ),
      );

      expect(line).toMatch(
        new RegExp(
          `^Maximum candidates: ${draftCandidateLimit(recommendationCount)} in total,`,
        ),
      );
    },
  );
});
