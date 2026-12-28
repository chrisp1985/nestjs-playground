import { describe, expect, it } from 'vitest';
import { CLUB_ANALYSIS_TOOLS } from '../../../agent/agent-tool-sets.js';
import {
  CANDIDATE_METRIC_IDS,
  findCandidateMetric,
} from '../../recruitment/candidate-metrics.js';
import { UNSUPPORTED_POSITIONS } from '../scoring/suitability-profiles.js';
import type { TransferAnalysisDraft } from '../transfer-analysis-draft.dto.js';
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

const ANY_CRITERIA = { positions: null };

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
  const TEXT = PROMPT.replace(/\s+/g, ' ');

  it('names every tool of the club analysis, and not the candidate search', () => {
    for (const tool of CLUB_ANALYSIS_TOOLS) {
      expect(PROMPT).toContain(tool);
    }

    expect(PROMPT).not.toContain('search_transfer_candidates');
  });

  it('gives the LLM no part in choosing players', () => {
    expect(TEXT).toContain(
      'Finding, scoring and ranking transfer candidates is not your task',
    );
    expect(TEXT).toContain('Never suggest a player to sign, in any field.');
    expect(keysOf(exampleDrafts())).not.toContain('candidates');
  });

  it('explains every criterion it is sent', () => {
    const criteria = validateTransferAnalysisRequest({
      clubId: 'club-1',
      season: '2026/2027',
      recommendationCount: 3,
    });
    const sent = JSON.parse(
      transferAnalysisUserPrompt(criteria, 1).split('\n\n')[0].slice(10),
    );

    for (const field of Object.keys(sent)) {
      expect(PROMPT).toContain(`\n- ${field}: `);
    }
  });

  it('says which positions cannot be scored', () => {
    for (const position of Object.keys(UNSUPPORTED_POSITIONS)) {
      expect(TEXT).toContain(
        `- ${position}: report a need you find, but no candidate can be scored`,
      );
    }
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
      'leave characteristics, limitations and squadNeeds all empty',
    );
  });

  it('leaves the metric catalogue to the tool definitions', () => {
    // Ids such as `starts` are also ordinary words; dotted ids are not.
    const named = CANDIDATE_METRIC_IDS.filter(
      (id) => id.includes('.') && PROMPT.includes(id),
    );

    expect(named.length).toBeLessThanOrEqual(3);
  });

  it('maps tool result paths to canonical metric ids', () => {
    expect(TEXT).toContain(
      'Result per90.goals has id goals.per90 and totals.goals has id goals.total',
    );
    expect(TEXT).toContain(
      'metrics.passing.passes.perMatch is metric passing.passes with measure per_match',
    );
    expect(TEXT).toContain('An unsupported id fails the analysis.');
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
    });

    it('lists the missing evidence', () => {
      expect(insufficientEvidenceShape().missingEvidence).not.toEqual([]);
    });
  });
});

describe('transferAnalysisUserPrompt', () => {
  it('carries the club criteria as JSON and the tool call budget', () => {
    const criteria: TransferAnalysisCriteria = {
      clubId: 'club-1',
      season: '2026/2027',
      leagueId: null,
      recruitmentLeagueIds: ['league-secret'],
      recommendationCount: 4,
      positions: ['striker'],
      recruitmentPolicy: {
        maxFeePerPlayerGbp: 777,
        excludedSellingClubIds: ['club-secret'],
        budgetEnforcement: 'strict',
      },
    };
    const prompt = transferAnalysisUserPrompt(criteria, 15);

    expect(JSON.parse(prompt.split('\n\n')[0].slice(10))).toEqual({
      clubId: 'club-1',
      season: '2026/2027',
      leagueId: null,
      positions: ['striker'],
    });
    expect(prompt.split('\n').at(-1)).toBe('Tool call budget: 15');
    // What concerns candidates only must not colour the club analysis.
    expect(prompt).not.toMatch(/secret|777|strict|recommendationCount/);
  });
});
