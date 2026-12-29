/*
 * Comparing the names two providers use. A match is only ever a reason to
 * look closer: it never identifies anybody by itself.
 */

/** Letters that Unicode does not decompose into a base letter and a mark. */
const LETTERS: Record<string, string> = {
  æ: 'ae',
  ð: 'd',
  đ: 'd',
  ı: 'i',
  ł: 'l',
  ø: 'o',
  œ: 'oe',
  ß: 'ss',
  þ: 'th',
};

/** Lower-case words of a-z and 0-9. Apostrophes join: "O'Reilly" is one word. */
export function nameWords(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[æðđıłøœßþ]/g, (letter) => LETTERS[letter])
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
}

export type PlayerNameMatch = 'full_name' | 'initial_and_last_name';

/**
 * Whether a provider's name can be the player's: the same words, or an
 * initial with the same remaining words ("B. Saka" for Bukayo Saka).
 */
export function matchPlayerName(
  name: string,
  providerName: string,
): PlayerNameMatch | null {
  const words = nameWords(name);
  const other = nameWords(providerName);

  if (words.length === 0 || other.length === 0) {
    return null;
  }

  if (words.join(' ') === other.join(' ')) {
    return 'full_name';
  }

  const [initial, ...rest] = other;

  return initial.length === 1 &&
    rest.length > 0 &&
    words.length > rest.length &&
    words[0].startsWith(initial) &&
    words.slice(-rest.length).join(' ') === rest.join(' ')
    ? 'initial_and_last_name'
    : null;
}

export type ClubNameMatch = 'same_name' | 'partial_name';

const CLUB_FORMS = new Set(['fc', 'afc', 'cf']);

/** Second, youth and women's teams, which share their club's name. */
const OTHER_TEAMS = /^(w|women|ii|iii|b|u\d\d|youth|reserves)$/;

/** The words that tell a club apart, without its legal form. */
export function clubWords(name: string): string[] {
  const words = nameWords(name);
  const distinctive = words.filter((word) => !CLUB_FORMS.has(word));

  return distinctive.length > 0 ? distinctive : words;
}

/** The same name, or one that contains the other's words. */
export function matchClubName(
  name: string,
  providerName: string,
): ClubNameMatch | null {
  const words = clubWords(name);
  const other = clubWords(providerName);
  const otherTeams = (items: string[]) =>
    items.filter((word) => OTHER_TEAMS.test(word)).join(' ');

  if (
    words.length === 0 ||
    other.length === 0 ||
    otherTeams(words) !== otherTeams(other)
  ) {
    return null;
  }

  if (words.join(' ') === other.join(' ')) {
    return 'same_name';
  }

  const [shorter, longer] =
    words.length < other.length ? [words, other] : [other, words];

  return shorter.every((word) => longer.includes(word)) ? 'partial_name' : null;
}
