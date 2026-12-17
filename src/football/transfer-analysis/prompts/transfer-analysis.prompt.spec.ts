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
  type TransferAnalysisDraft,
} from '../transfer-analysis-draft.dto.js';
import { parseTransferAnalysisDraft } from '../transfer-analysis-draft.validation.js';
import {
  teamMetricMethod,
  validateTransferAnalysisRequest,
} from '../transfer-analysis.validation.js';
import { TRANSFER_ANALYSIS_SYSTEM_PROMPT as PROMPT } from './transfer-analysis.prompt.js';

/** The output shape, read back from the prompt text as the LLM sees it. */
function outputShape(): TransferAnalysisDraft {
  const start = PROMPT.indexOf('\n{\n');
  const end = PROMPT.indexOf('\n}\n', start);

  return JSON.parse(PROMPT.slice(start, end + 2)) as TransferAnalysisDraft;
}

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

  it('shows an output shape that the draft validation accepts', () => {
    expect(() =>
      parseTransferAnalysisDraft(outputShape(), {
        recommendationCount: 1,
        positions: null,
      }),
    ).not.toThrow();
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
        ...shape.squadNeeds,
      ].flatMap((item) => item.evidence);

      expect(evidence.map((item) => item.kind).toSorted()).toEqual([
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
});
