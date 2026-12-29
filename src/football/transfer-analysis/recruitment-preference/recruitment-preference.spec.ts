import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ASSESSED_ON,
  dateOfBirth,
  gathered,
  recruitmentProfile,
} from '../../../../test/support/recruitment-evidence.fixtures.js';
import { MAX_CITED_RECORDS } from '../feasibility/transfer-feasibility.rules.js';
import { ageOn } from '../recruitment-evidence/player-age.js';
import type { PlayerDateOfBirth } from '../recruitment-evidence/recruitment-evidence.types.js';
import {
  InvalidRecruitmentProfilesError,
  parseRecruitmentProfilesFile,
  type ClubRecruitmentProfile,
} from './club-recruitment-profile.js';
import { ConfiguredClubRecruitmentProfileSource } from './club-recruitment-profile.source.js';
import {
  AGE_PREFERENCE_RULES,
  assessRecruitmentPreference,
  preferenceAdjustment,
} from './recruitment-preference.rules.js';
import {
  checkRecruitmentPreference,
  recruitmentPreference,
} from './recruitment-preference.validation.js';

/** Every assessment made here must also pass the runtime validation. */
function assess(
  datesOfBirth: PlayerDateOfBirth[],
  profile: ClubRecruitmentProfile | null = recruitmentProfile(),
  status: 'found' | 'failed' = 'found',
) {
  const result = assessRecruitmentPreference({
    profile,
    playerId: 'p_1',
    suitabilityScore: 70,
    evidence: { ...gathered({ datesOfBirth }), status },
  });
  const issues: string[] = [];

  expect(
    recruitmentPreference(
      JSON.parse(JSON.stringify(result)),
      'preference',
      issues,
    ),
  ).toEqual(result);
  checkRecruitmentPreference(
    result,
    {
      clubId: 'c_target',
      playerId: 'p_1',
      suitabilityScore: 70,
      assessedOn: ASSESSED_ON,
    },
    'preference',
    issues,
  );
  expect(issues).toEqual([]);

  return result;
}

describe('ageOn', () => {
  it.each([
    ['the day before the birthday', '2003-12-02', '2026-12-01', 22],
    ['the birthday', '2003-12-01', '2026-12-01', 23],
    ['the day after the birthday', '2003-11-30', '2026-12-01', 23],
    ['the last day of a year', '2004-01-01', '2026-12-31', 22],
    ['the first day of a year', '2004-01-01', '2027-01-01', 23],
    ['a leap day, on 28 February', '2004-02-29', '2027-02-28', 22],
    ['a leap day, on 1 March', '2004-02-29', '2027-03-01', 23],
    ['a leap day, in a leap year', '2004-02-29', '2028-02-29', 24],
  ])('counts completed years on %s', (_label, born, date, expected) => {
    expect(ageOn(born, date)).toBe(expected);
  });
});

describe('age evidence', () => {
  it('gives the age at the assessment, not at the date of the record', () => {
    // 22 when the source was written, 23 at the assessment.
    expect(assess([dateOfBirth({ dateOfBirth: '2003-11-15' })]).age).toEqual({
      status: 'known',
      reason: null,
      years: 23,
      dateOfBirth: '2003-11-15',
      statement: expect.stringContaining('Synthetic Source'),
      evidence: [
        { ...dateOfBirth({ dateOfBirth: '2003-11-15' }), use: 'used' },
      ],
    });
  });

  it.each<[string, PlayerDateOfBirth[], string]>([
    ['without a record', [], 'no_evidence'],
    [
      "with another player's only",
      [dateOfBirth({ playerId: 'p_2' })],
      'no_evidence',
    ],
    [
      'with one dated after the assessment',
      [dateOfBirth({ asOfDate: '2026-12-02' })],
      'no_current_evidence',
    ],
    [
      'when sources conflict, even by a day',
      [
        dateOfBirth(),
        dateOfBirth({
          recordId: 'dob-2',
          source: 'Another Source',
          dateOfBirth: '2003-05-02',
        }),
      ],
      'conflicting_evidence',
    ],
    [
      'when one source contradicts itself on one date',
      [
        dateOfBirth(),
        dateOfBirth({ recordId: 'dob-2', dateOfBirth: '2001-05-01' }),
      ],
      'conflicting_evidence',
    ],
  ])('is unknown, and adjusts nothing, %s', (_label, records, reason) => {
    const { age, adjustment } = assess(records);

    expect(age).toMatchObject({
      status: 'unknown',
      reason,
      years: null,
      dateOfBirth: null,
    });
    expect(adjustment).toMatchObject({
      reason: 'age_unknown',
      points: 0,
      rankingScore: 70,
    });
  });

  it('is unknown when the evidence could not be read', () => {
    expect(assess([], undefined, 'failed').age.reason).toBe('lookup_failed');
  });

  it("uses a source's correction, and does not go stale", () => {
    const { age } = assess([
      dateOfBirth({ asOfDate: '2015-01-01', dateOfBirth: '2001-05-01' }),
      dateOfBirth({ recordId: 'dob-2', asOfDate: '2016-01-01' }),
    ]);

    expect(age).toMatchObject({ years: 23, dateOfBirth: '2003-05-01' });
    expect(age.evidence.map((item) => item.use)).toEqual([
      'used',
      'superseded',
    ]);
  });

  it('quotes a bounded number of records, never hiding a conflict', () => {
    const agreeing = Array.from({ length: MAX_CITED_RECORDS + 2 }, (_, i) =>
      dateOfBirth({ recordId: `dob-${i}`, source: `Source ${i}` }),
    );
    const older = dateOfBirth({
      recordId: 'dob-old',
      source: 'Older Source',
      asOfDate: '2020-01-01',
      dateOfBirth: '2002-05-01',
    });

    expect(assess(agreeing).age).toMatchObject({ status: 'known', years: 23 });

    const { age } = assess([...agreeing, older]);

    expect(age.reason).toBe('conflicting_evidence');
    expect(age.evidence).toHaveLength(MAX_CITED_RECORDS);
    expect(age.evidence.map((item) => item.recordId)).toContain('dob-old');
  });
});

describe('preference adjustment', () => {
  const points = (years: number | null, profile = recruitmentProfile()) =>
    preferenceAdjustment(profile, years, 70).points;

  it('is highest within the range, and falls evenly to its limit outside', () => {
    // Ages 20 to 24 are preferred.
    expect(
      [16, 17, 18, 19, 20, 24, 25, 26, 27, 28].map((y) => points(y)),
    ).toEqual([-5, -2.5, 0, 2.5, 5, 5, 2.5, 0, -2.5, -5]);
    expect(points(null)).toBe(0);
  });

  it('never exceeds the limit, whatever the age or strength', () => {
    for (const strength of [0.1, 0.33, 0.5, 1]) {
      const profile = recruitmentProfile({}, { strength });

      for (let years = 10; years <= 60; years++) {
        const adjustment = preferenceAdjustment(profile, years, 70);

        expect(Math.abs(adjustment.points)).toBeLessThanOrEqual(
          adjustment.limitPoints,
        );
        expect(adjustment.limitPoints).toBeLessThanOrEqual(
          AGE_PREFERENCE_RULES.maxPoints,
        );
        expect(Object.is(adjustment.points, -0)).toBe(false);
      }
    }
  });

  it('scales with the strength, and depends on the profile', () => {
    expect(points(22, recruitmentProfile({}, { strength: 0.5 }))).toBe(2.5);
    expect(
      points(
        22,
        recruitmentProfile({}, { preferredMinAge: 27, preferredMaxAge: 32 }),
      ),
    ).toBe(-5);
  });

  it.each([
    ['no profile', null, 'no_profile'],
    [
      'a disabled profile',
      recruitmentProfile({ enabled: false }),
      'profile_disabled',
    ],
  ])('leaves the score alone with %s', (_label, profile, reason) => {
    expect(assess([dateOfBirth()], profile).adjustment).toMatchObject({
      reason,
      yearsOutsideRange: null,
      limitPoints: 0,
      points: 0,
      rankingScore: 70,
    });
  });

  it('explains itself, as a configured assumption', () => {
    const { adjustment, limitations } = assess([
      dateOfBirth({ dateOfBirth: '1998-01-01' }),
    ]);

    expect(adjustment).toMatchObject({
      reason: 'age_above_range',
      yearsOutsideRange: 4,
      points: -5,
      rankingScore: 65,
    });
    expect(adjustment.statement).toBe(
      'The configured recruitment profile "Synthetic Profile" assumes a preference for ages 20 to 24. At 28 the player is 4 years above that range, which lowers the score used for ordering within the tier by 5 points, from 70 to 65. The limit is 5 points either way, and the suitability score stays 70.',
    );
    expect(limitations.join(' ')).toContain('not a verified strategy');
  });

  it('calls age a proxy for resale only where the profile does', () => {
    const limitationsFor = (rationale: 'resale_proxy' | 'experience') =>
      assess(
        [dateOfBirth()],
        recruitmentProfile({}, { rationale }),
      ).limitations.join(' ');

    expect(limitationsFor('resale_proxy')).toContain(
      'only as a proxy for resale potential. No future price, fee or probability is estimated.',
    );
    expect(limitationsFor('experience')).not.toMatch(/resale/i);
  });
});

describe('club recruitment profiles', () => {
  const file = (...profiles: unknown[]) => ({ formatVersion: 1, profiles });

  it('reads profiles of several clubs', async () => {
    const other = recruitmentProfile({ profileId: 'other', clubId: 'c_other' });
    const source = new ConfiguredClubRecruitmentProfileSource(
      parseRecruitmentProfilesFile(file(recruitmentProfile(), other)),
    );

    expect(await source.findProfile('c_target')).toEqual(recruitmentProfile());
    expect(await source.findProfile('c_other')).toEqual(other);
    expect(await source.findProfile('c_none')).toBeNull();
  });

  it.each<[string, unknown, RegExp]>([
    ['another format', { ...file(), formatVersion: 2 }, /formatVersion/],
    [
      'a reversed range',
      file(recruitmentProfile({}, { preferredMinAge: 25 })),
      /preferredMinAge must not exceed/,
    ],
    [
      'a strength above 1',
      file(recruitmentProfile({}, { strength: 1.1 })),
      /strength must be a number from 0.1 to 1/,
    ],
    [
      'a strength of 0',
      file(recruitmentProfile({}, { strength: 0 })),
      /strength must be/,
    ],
    [
      'a fractional age',
      file(recruitmentProfile({}, { preferredMaxAge: 24.5 })),
      /preferredMaxAge must be an integer/,
    ],
    [
      'an unsupported field',
      file({ ...recruitmentProfile(), hardAgeLimit: 30 }),
      /unsupported fields: hardAgeLimit/,
    ],
    [
      'two profiles of one club',
      file(recruitmentProfile(), recruitmentProfile({ profileId: 'second' })),
      /clubId/,
    ],
  ])('rejects %s', (_label, input, issue) => {
    expect(() => parseRecruitmentProfilesFile(input)).toThrow(issue);
  });

  it('loads a file, holds nothing without one, and refuses a broken one', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'recruitment-profiles-'));
    const path = join(directory, 'profiles.json');
    const { fromFile } = ConfiguredClubRecruitmentProfileSource;

    try {
      writeFileSync(path, JSON.stringify(file(recruitmentProfile())));
      expect(await fromFile(path).findProfile('c_target')).toEqual(
        recruitmentProfile(),
      );
      expect(await fromFile(' ').findProfile('c_target')).toBeNull();

      writeFileSync(path, '{');
      expect(() => fromFile(path)).toThrow(InvalidRecruitmentProfilesError);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
