const commonWords = new Set(
  'a an the and or but as at by for from in into of on to with is are was were be been has have had he she it they him her them his its their who that which this these those'.split(
    ' ',
  ),
);

function singular(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  return word.length > 3 && !/(?:ss|us|is)$/u.test(word) ? word.replace(/s$/u, '') : word;
}

export function factWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/['’]s(?![\p{L}\p{N}])/gu, '')
    .match(/[\p{L}\p{N}]+/gu);
  return new Set(
    words
      ?.filter((word) => !commonWords.has(word))
      .map((word) => (word.length > 4 && word.endsWith('ied') ? word.slice(0, -3) + 'y' : singular(word))),
  );
}

export function factOverlap(source: ReadonlySet<string>, target: ReadonlySet<string>): number {
  return [...source].filter((word) => target.has(word)).length;
}

const units =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const numbers = new Map([...units.map((word, value) => [word, value] as const), ...tens.map((word, i) => [word, (i + 2) * 10] as const)]);
const numberWord = [...numbers.keys(), 'hundred', 'thousand', 'million', 'billion'].join('|');
const number = new RegExp(`\\b(?:\\d+|(?:${numberWord})(?:[ -](?:(?:${numberWord})\\b))*)\\b`, 'giu');

function counts(text: string): [string, string][] {
  const lower = text.toLowerCase();
  return [...lower.matchAll(number)].flatMap((match) => {
    const [value] = match;
    const noun = lower.slice(match.index + value.length).match(/^\s+([\p{L}]+)/u)?.[1];
    if (!noun || commonWords.has(noun)) return [];
    const parts = value.split(/[ -]/u);
    const equivalent = parts.every((word) => numbers.has(word)) ? String(parts.reduce((sum, word) => sum + numbers.get(word)!, 0)) : value;
    return [[singular(noun), equivalent]];
  });
}

export function conflictingCardCount(field: string, text: string, live: readonly { text: string }[]): boolean {
  if (field === 'rule' || field === 'members') {
    const detail = field === 'members' ? text.slice(text.indexOf(':') + 1) : text;
    return /\p{Nd}/u.test(detail) || !detail.matchAll(number).next().done;
  }
  const incoming = counts(text);
  return incoming.length > 0 && live.some(({ text }) => counts(text).some(([noun, value]) => incoming.some(([n, v]) => n === noun && v !== value)));
}
