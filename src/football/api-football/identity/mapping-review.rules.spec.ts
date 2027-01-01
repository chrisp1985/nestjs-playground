import { describe, expect, it } from 'vitest';
import type {
  CanonicalPlayer,
  IdentityMapping,
} from './identity-mapping.types.js';
import {
  approvalProblem,
  assessSelections,
  countMapped,
  parseReviewFile,
  REVIEW_FILE_VERSION,
  reviewEntries,
  type MappingSelection,
} from './mapping-review.rules.js';

const player = (playerId: string): CanonicalPlayer => ({
  playerId,
  name: `Name ${playerId}`,
  clubId: 't_1',
  clubName: 'Club',
  shirtNumber: '9',
});

const mapping = (
  canonicalId: string,
  providerId: string,
  extra: Partial<IdentityMapping> = {},
): IdentityMapping => ({
  canonicalId,
  canonicalName: `Name ${canonicalId}`,
  providerId,
  providerName: `Provider ${providerId}`,
  status: 'suggested',
  evidence: {
    method: 'club_squad',
    providerShirtNumber: 9,
    observedClubId: 't_1',
    providerClubId: '42',
  },
  reviewedBy: null,
  reviewedAt: null,
  reviewNote: null,
  updatedAt: new Date('2026-01-02T00:00:00Z'),
  ...extra,
});

const players = [player('p_1'), player('p_2')];
const clubs = [mapping('t_1', '42', { status: 'approved' })];

/** As a reviewer would select them from a report on `stored`. */
const select = (
  stored: IdentityMapping[],
  note: string | null = null,
): MappingSelection[] =>
  reviewEntries(players, stored, clubs).map(
    ({ playerId, providerId, reviewToken }) => ({
      playerId,
      providerId,
      reviewToken,
      note,
    }),
  );

describe('reviewEntries', () => {
  it('shows what the reviewer needs, and decides nothing', () => {
    const [entry] = reviewEntries(players, [mapping('p_1', '7')], clubs);

    expect(entry).toMatchObject({
      decision: null,
      note: null,
      noteRequired: false,
      blockedBy: [],
      playerId: 'p_1',
      name: 'Name p_1',
      shirtNumber: '9',
      providerId: '7',
      providerName: 'Provider 7',
      providerShirtNumber: 9,
      status: 'suggested',
      matchEvidence: { method: 'club_squad' },
      competingMappings: [],
    });
  });

  it('has only open mappings of the players of the club', () => {
    const entries = reviewEntries(
      players,
      [
        mapping('p_1', '7', { status: 'approved' }),
        mapping('p_1', '8', { status: 'rejected' }),
        mapping('p_2', '9', { status: 'ambiguous' }),
        mapping('p_other', '10'),
      ],
      clubs,
    );

    expect(entries).toMatchObject([{ providerId: '9', noteRequired: true }]);
  });

  it('names competitors on either side, from other clubs too', () => {
    const [entry] = reviewEntries(
      [player('p_1')],
      [
        mapping('p_1', '7', { status: 'ambiguous' }),
        mapping('p_1', '8', { status: 'ambiguous' }),
        mapping('p_other', '7', { status: 'approved' }),
        mapping('p_2', '7', { status: 'rejected' }),
      ],
      clubs,
    );

    expect(entry.competingMappings).toMatchObject([
      { playerId: 'p_1', providerId: '8', status: 'ambiguous' },
      { playerId: 'p_other', providerId: '7', status: 'approved' },
    ]);
  });

  it.each([
    ['player', mapping('p_1', '8', { status: 'approved' })],
    ['provider player', mapping('p_other', '7', { status: 'approved' })],
  ])('shows an approval of the same %s as blocking', (_name, competitor) => {
    const stored = [mapping('p_1', '7'), competitor];
    const [entry] = reviewEntries([player('p_1')], stored, clubs);

    expect(entry).toMatchObject({
      noteRequired: false,
      blockedBy: [
        {
          playerId: competitor.canonicalId,
          providerId: competitor.providerId,
          status: 'approved',
        },
      ],
    });
    // A note does not help, as the report says.
    expect(
      approvalProblem('player', stored[0], 'Checked.', stored, clubs),
    ).toContain('already approved');
  });

  it('is not blocked by a competitor nobody approved', () => {
    const [entry] = reviewEntries(
      [player('p_1')],
      [
        mapping('p_1', '7', { status: 'ambiguous' }),
        mapping('p_1', '8', { status: 'ambiguous' }),
        mapping('p_other', '7', { status: 'rejected' }),
      ],
      clubs,
    );

    expect(entry).toMatchObject({ noteRequired: true, blockedBy: [] });
  });

  it('keeps an unknown shirt number unknown', () => {
    const [entry] = reviewEntries(
      players,
      [mapping('p_1', '7', { evidence: { method: 'profile_search' } })],
      clubs,
    );

    expect(entry.providerShirtNumber).toBeNull();
  });
});

describe('assessSelections', () => {
  it('accepts an unchanged suggestion', () => {
    const stored = [mapping('p_1', '7'), mapping('p_2', '8')];

    expect(
      assessSelections(select(stored), players, stored, clubs).map(
        ({ outcome }) => outcome,
      ),
    ).toEqual(['valid', 'valid']);
  });

  it('needs a note of its own for an ambiguous mapping', () => {
    const stored = [mapping('p_1', '7', { status: 'ambiguous' })];

    expect(
      assessSelections(select(stored), players, stored, clubs)[0],
    ).toMatchObject({
      outcome: 'refused',
      problems: [expect.stringContaining('a note has to say')],
    });
    expect(
      assessSelections(select(stored, 'Checked.'), players, stored, clubs)[0]
        .outcome,
    ).toBe('valid');
  });

  it.each([
    ['the same player', mapping('p_1', '8', { status: 'ambiguous' })],
    ['the same provider player', mapping('p_2', '7', { status: 'ambiguous' })],
  ])('refuses both when %s is selected twice', (_name, second) => {
    const stored = [mapping('p_1', '7', { status: 'ambiguous' }), second];

    for (const result of assessSelections(
      select(stored, 'Checked.'),
      players,
      stored,
      clubs,
    )) {
      expect(result.problems).toEqual([
        expect.stringContaining('more than once'),
      ]);
    }
  });

  it('refuses a pair whose identity was approved for another', () => {
    const before = [mapping('p_1', '7')];
    const stored = [...before, mapping('p_9', '7', { status: 'approved' })];

    expect(
      assessSelections(select(before), players, stored, clubs)[0].problems,
    ).toContainEqual(expect.stringContaining('already approved'));
  });

  it.each([
    ['the evidence', [mapping('p_1', '7', { evidence: { other: 1 } })]],
    ['the status', [mapping('p_1', '7', { status: 'ambiguous' })]],
    ['a rejection', [mapping('p_1', '7', { status: 'rejected' })]],
    ['a competitor', [mapping('p_1', '7'), mapping('p_9', '7')]],
    ['its removal', []],
  ])('refuses a mapping after a change of %s', (_name, stored) => {
    const [result] = assessSelections(
      select([mapping('p_1', '7')], 'Checked.'),
      players,
      stored,
      clubs,
    );

    expect(result.outcome).toBe('refused');
    expect(result.problems).toContainEqual(
      expect.stringContaining('changed since the report'),
    );
  });

  it('refuses a player of another club', () => {
    const stored = [mapping('p_1', '7')];

    expect(
      assessSelections(select(stored), [player('p_2')], stored, clubs)[0]
        .outcome,
    ).toBe('refused');
  });

  it('leaves an approved pair to its first reviewer', () => {
    const [result] = assessSelections(
      select([mapping('p_1', '7')]),
      players,
      [mapping('p_1', '7', { status: 'approved', reviewedBy: 'First' })],
      clubs,
    );

    expect(result).toMatchObject({
      outcome: 'already_approved',
      problems: [],
      approvedBy: 'First',
    });
  });
});

describe('the club mapping a suggestion rests on', () => {
  const stored = [mapping('p_1', '7')];

  it.each([
    ['revoked', []],
    ['replaced', [mapping('t_1', '43', { status: 'approved' })]],
  ])('refuses an earlier selection once it is %s', (_name, now) => {
    const [result] = assessSelections(select(stored), players, stored, now);

    expect(result.problems).toEqual([
      expect.stringContaining('changed since the report'),
      expect.stringContaining('club mapping that is not approved'),
    ]);
  });

  it('asks for a note in a new report, and for a single approval', () => {
    expect(reviewEntries(players, stored, [])[0]).toMatchObject({
      clubMappingApproved: false,
      noteRequired: true,
    });
    expect(approvalProblem('player', stored[0], null, stored, [])).toContain(
      'a note has to say',
    );
    expect(
      approvalProblem('player', stored[0], null, stored, clubs),
    ).toBeNull();
    // A club rests on no other club.
    expect(approvalProblem('club', stored[0], null, stored, [])).toBeNull();
  });
});

describe('approvalProblem', () => {
  it('needs a note for a pair nobody suggested', () => {
    const pair = { canonicalId: 'p_1', providerId: '7' };

    expect(approvalProblem('player', pair, null, [], clubs)).toContain(
      'not suggested',
    );
    expect(approvalProblem('player', pair, 'Checked.', [], clubs)).toBeNull();
  });
});

describe('countMapped', () => {
  it('does not count players without an approval as mapped', () => {
    const stored = [
      mapping('p_1', '7', { status: 'approved' }),
      mapping('p_2', '8', { status: 'ambiguous' }),
      mapping('p_2', '9', { status: 'ambiguous' }),
      mapping('p_3', '10', { status: 'rejected' }),
    ];

    expect(countMapped(null, stored, 100)).toEqual({
      players: 100,
      approved: 1,
      withoutApprovedMapping: 99,
      awaitingReview: 1,
    });
    expect(countMapped(['p_2', 'p_3'], stored)).toEqual({
      players: 2,
      approved: 0,
      withoutApprovedMapping: 2,
      awaitingReview: 1,
    });
  });
});

describe('parseReviewFile', () => {
  const entry = {
    decision: 'approve',
    note: null,
    playerId: 'p_1',
    providerId: '7',
    reviewToken: 'token',
  };
  const file = (...mappings: unknown[]) =>
    JSON.stringify({ version: 1, club: { clubId: 't_1' }, mappings });

  it('takes only what was marked', () => {
    expect(
      parseReviewFile(
        `\uFEFF${file(entry, { ...entry, decision: null }, { ...entry, playerId: 'p_2', note: ' Checked. ' })}`,
      ),
    ).toEqual({
      clubId: 't_1',
      selections: [
        { playerId: 'p_1', providerId: '7', reviewToken: 'token', note: null },
        {
          playerId: 'p_2',
          providerId: '7',
          reviewToken: 'token',
          note: 'Checked.',
        },
      ],
    });
  });

  it('reads back a report a reviewer marked', () => {
    const stored = [mapping('p_1', '7'), mapping('p_2', '8')];
    const report = JSON.parse(
      JSON.stringify({
        version: REVIEW_FILE_VERSION,
        club: { clubId: 't_1' },
        mappings: reviewEntries(players, stored, clubs),
      }),
    );
    report.mappings[1].decision = 'approve';

    const { selections } = parseReviewFile(JSON.stringify(report));

    expect(assessSelections(selections, players, stored, clubs)).toMatchObject([
      { playerId: 'p_2', outcome: 'valid' },
    ]);
  });

  it.each([
    ['no JSON', '{', 'valid JSON'],
    ['another version', '{"version":2}', 'version'],
    ['no mappings', '{"version":1}', 'mappings'],
    ['an untouched report', file({ ...entry, decision: null }), 'no mapping'],
    ['another decision', file({ ...entry, decision: true }), 'decision'],
    ['a missing decision', file({ ...entry, decision: undefined }), 'decision'],
    ['a note of a wrong type', file({ ...entry, note: 1 }), 'note'],
    ['no token', file({ ...entry, reviewToken: '' }), 'reviewToken'],
    ['a numeric id', file({ ...entry, providerId: 7 }), 'providerId'],
  ])('refuses %s', (_name, text, message) => {
    expect(() => parseReviewFile(text)).toThrow(message);
  });
});
