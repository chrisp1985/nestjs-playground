import { describe, expect, it } from 'vitest';
import { OBSERVED_POSITIONS } from '../squad/position-mapping.js';
import { TRANSFER_ANALYSIS_SYSTEM_PROMPT as PROMPT } from './prompts/transfer-analysis.prompt.js';
import type { TransferAnalysisDraft } from './transfer-analysis-draft.dto.js';
import { TRANSFER_ANALYSIS_DRAFT_SCHEMA as SCHEMA } from './transfer-analysis-draft.schema.js';
import {
  InvalidTransferAnalysisDraftError,
  parseTransferAnalysisDraft,
} from './transfer-analysis-draft.validation.js';
import { EVIDENCE_KINDS } from './transfer-analysis.validation.js';

type Schema = Record<string, unknown>;

/*
 * The keywords Anthropic structured outputs accept, as this schema may use
 * them (https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules).
 * Anything else (oneOf, not, maxItems, minLength, minimum, pattern...) is
 * refused here, so an unsupported feature fails a test rather than a run.
 */
const ALLOWED_KEYWORDS = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minItems',
  'enum',
  'const',
  'anyOf',
  '$ref',
  '$defs',
  'description',
]);

/** Every subschema, with its path. */
function* walk(schema: Schema, path = '#'): Generator<[string, Schema]> {
  yield [path, schema];

  for (const [key, value] of Object.entries(schema)) {
    if (key === 'properties' || key === '$defs') {
      for (const [name, child] of Object.entries(value as Schema)) {
        yield* walk(child as Schema, `${path}/${key}/${name}`);
      }
    } else if (key === 'items') {
      yield* walk(value as Schema, `${path}/items`);
    } else if (key === 'anyOf') {
      for (const [index, child] of (value as Schema[]).entries()) {
        yield* walk(child, `${path}/anyOf/${index}`);
      }
    }
  }
}

function resolve(ref: string): Schema {
  const name = ref.replace('#/$defs/', '');
  const defs = SCHEMA.$defs as Record<string, Schema>;

  expect(defs).toHaveProperty(name);
  return defs[name];
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';

  return typeof value;
}

/**
 * Checks a value against the supported subset only, as the provider's
 * grammar would constrain it. Returns the paths that do not conform.
 */
function conformance(value: unknown, schema: Schema, path = '$'): string[] {
  if (typeof schema.$ref === 'string') {
    return conformance(value, resolve(schema.$ref), path);
  }

  if (Array.isArray(schema.anyOf)) {
    return (schema.anyOf as Schema[]).some(
      (option) => conformance(value, option, path).length === 0,
    )
      ? []
      : [`${path} matches no anyOf option`];
  }

  if ('const' in schema && value !== schema.const) {
    return [`${path} must be ${JSON.stringify(schema.const)}`];
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return [`${path} is not in the enum`];
  }

  if (schema.type !== undefined && typeOf(value) !== schema.type) {
    return [`${path} must be ${String(schema.type)}`];
  }

  if (schema.type === 'array') {
    const items = value as unknown[];

    return [
      ...(items.length < ((schema.minItems as number | undefined) ?? 0)
        ? [`${path} has too few items`]
        : []),
      ...items.flatMap((item, index) =>
        conformance(item, schema.items as Schema, `${path}[${index}]`),
      ),
    ];
  }

  if (schema.type === 'object') {
    const record = value as Record<string, unknown>;
    const properties = schema.properties as Record<string, Schema>;

    return [
      ...Object.keys(record)
        .filter((key) => !Object.hasOwn(properties, key))
        .map((key) => `${path}.${key} is not allowed`),
      ...(schema.required as string[])
        .filter((key) => !Object.hasOwn(record, key))
        .map((key) => `${path}.${key} is required`),
      ...Object.entries(properties)
        .filter(([key]) => Object.hasOwn(record, key))
        .flatMap(([key, child]) =>
          conformance(record[key], child, `${path}.${key}`),
        ),
    ];
  }

  return [];
}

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

function exampleDraft(): TransferAnalysisDraft {
  return structuredClone(exampleDrafts()[0]);
}

function objectAt(path: string): Schema {
  const node = [...walk(SCHEMA)].find(([at]) => at === path);

  expect(node, path).toBeDefined();
  return node![1];
}

describe('TRANSFER_ANALYSIS_DRAFT_SCHEMA', () => {
  describe('provider compatibility', () => {
    it('uses only supported keywords', () => {
      for (const [path, schema] of walk(SCHEMA)) {
        for (const keyword of Object.keys(schema)) {
          expect(ALLOWED_KEYWORDS.has(keyword), `${path}: ${keyword}`).toBe(
            true,
          );
        }
      }
    });

    it('closes every object and requires all of its properties', () => {
      const objects = [...walk(SCHEMA)].filter(
        ([, schema]) => schema.type === 'object',
      );

      expect(objects.length).toBeGreaterThan(5);

      for (const [path, schema] of objects) {
        expect(schema.additionalProperties, path).toBe(false);
        expect(schema.required, path).toEqual(
          Object.keys(schema.properties as Schema),
        );
      }
    });

    it('uses minItems of 0 or 1 only, and anyOf without sibling keywords', () => {
      for (const [path, schema] of walk(SCHEMA)) {
        if ('minItems' in schema) {
          expect([0, 1], path).toContain(schema.minItems);
        }

        if ('anyOf' in schema) {
          expect(Object.keys(schema), path).toEqual(['anyOf']);
        }
      }
    });

    it('resolves every $ref locally, without recursion', () => {
      for (const [path, schema] of walk(SCHEMA)) {
        if ('$ref' in schema) {
          expect(schema.$ref, path).toMatch(/^#\/\$defs\/\w+$/);

          const target = resolve(schema.$ref as string);

          expect(JSON.stringify(target), path).not.toContain(
            `"${schema.$ref as string}"`,
          );
        }
      }
    });

    it('stays well within the complexity limits', () => {
      const nodes = [...walk(SCHEMA)].map(([, schema]) => schema);

      // Limits: 16 union-typed parameters, 24 optional parameters.
      expect(nodes.filter((schema) => 'anyOf' in schema)).toHaveLength(2);
      expect(nodes.filter((schema) => Array.isArray(schema.type))).toEqual([]);
    });

    it('is plain JSON', () => {
      expect(JSON.parse(JSON.stringify(SCHEMA))).toEqual(SCHEMA);
    });
  });

  describe('contract', () => {
    it('lists exactly the draft fields', () => {
      expect(SCHEMA.required).toEqual([
        'executiveSummary',
        'tacticalAssessment',
        'squadNeeds',
        'candidates',
        'shortfallReason',
        'missingEvidence',
      ]);
    });

    it('defines one closed variant per evidence reference kind', () => {
      const variants = objectAt('#/$defs/evidenceReference').anyOf as Schema[];
      const fields = Object.fromEntries(
        variants.map((variant) => {
          const properties = variant.properties as Record<string, Schema>;

          return [properties.kind.const, Object.keys(properties)];
        }),
      );

      expect(fields).toEqual({
        team_metric: ['kind', 'metric', 'measure'],
        formation: ['kind', 'formation'],
        position_usage: ['kind', 'position'],
        player_metric: ['kind', 'playerId', 'metric'],
      });
      expect(Object.keys(fields).toSorted()).toEqual(
        [...EVIDENCE_KINDS].toSorted(),
      );
    });

    it('restricts positions, priorities and statuses to their enums', () => {
      expect(
        objectAt('#/properties/squadNeeds/items/properties/position').enum,
      ).toEqual([...OBSERVED_POSITIONS]);
      expect(
        objectAt(
          '#/properties/candidates/items/properties/role/properties/position',
        ).enum,
      ).toEqual([...OBSERVED_POSITIONS]);
      expect(
        objectAt('#/properties/squadNeeds/items/properties/priority').enum,
      ).toEqual(['high', 'medium', 'low']);
      expect(
        objectAt('#/properties/tacticalAssessment/properties/status').enum,
      ).toEqual(['assessed', 'insufficient_evidence']);
    });

    it('accepts both example drafts of the prompt', () => {
      const drafts = exampleDrafts();

      expect(drafts).toHaveLength(2);

      for (const draft of drafts) {
        expect(conformance(draft, SCHEMA)).toEqual([]);
      }
    });
  });

  describe('unexpected structures', () => {
    it('rejects a field the contract does not have, such as squadNeeds[].search', () => {
      const draft = exampleDraft();

      (draft.squadNeeds[0] as unknown as Record<string, unknown>).search = {
        sort: 'interceptions.per90',
      };

      expect(conformance(draft, SCHEMA)).toEqual([
        '$.squadNeeds[0].search is not allowed',
      ]);
    });

    it('rejects an evidence reference mixing the fields of two kinds', () => {
      const draft = exampleDraft();

      draft.squadNeeds[0].evidence[0] = {
        kind: 'position_usage',
        position: 'centre_back',
        metric: 'interceptions.per90',
      } as never;

      expect(conformance(draft, SCHEMA)).toEqual([
        '$.squadNeeds[0].evidence[0] matches no anyOf option',
      ]);
    });

    it('rejects a missing field, a bare-string observation and empty evidence', () => {
      const draft = exampleDraft() as unknown as Record<string, unknown>;
      const tactical = draft.tacticalAssessment as Record<string, unknown>;

      delete draft.missingEvidence;
      tactical.limitations = ['Few chances created'];
      (draft.squadNeeds as { evidence: unknown[] }[])[0].evidence = [];

      expect(conformance(draft, SCHEMA)).toEqual([
        '$.missingEvidence is required',
        '$.tacticalAssessment.limitations[0] must be object',
        '$.squadNeeds[0].evidence has too few items',
      ]);
    });
  });

  describe('runtime validation stays authoritative', () => {
    it('still rejects a schema-conforming draft that breaks business rules', () => {
      const draft = exampleDraft();
      const [template] = draft.candidates;

      // Nine candidates for four recommendations: allowed by the schema,
      // which cannot express the limit of eight.
      draft.candidates = Array.from({ length: 9 }, (_, index) => ({
        ...template,
        playerId: `p_${index}`,
      }));

      expect(conformance(draft, SCHEMA)).toEqual([]);
      expect(() =>
        parseTransferAnalysisDraft(draft, {
          recommendationCount: 4,
          positions: ['centre_back', 'striker'],
        }),
      ).toThrow(
        new InvalidTransferAnalysisDraftError([
          'candidates must contain from 0 to 8 entries',
        ]),
      );
    });

    it('still rejects metric ids and duplicates the schema leaves open', () => {
      const draft = exampleDraft();

      draft.candidates[0].relevantMetrics = ['madeUp.metric'];
      draft.candidates.push({ ...draft.candidates[0] });

      expect(conformance(draft, SCHEMA)).toEqual([]);
      expect(() =>
        parseTransferAnalysisDraft(draft, {
          recommendationCount: 2,
          positions: null,
        }),
      ).toThrow(InvalidTransferAnalysisDraftError);
    });
  });
});
