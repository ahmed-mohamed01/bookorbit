import { cleanText } from './list-book';

const ROLES =
  'translated|illustrated|illustrations|edited|adapted|abridged|annotated|compiled|selected|introduced|introduction|foreword|afterword|read|narrated|art';
const LEADING_EDITOR = /^(?:edited|compiled|selected)\s+by\s*/i;
const OTHER_CREDITS = new RegExp(`(?:,|\\s)\\s*(?:(?:and|with|an?|cover)\\s+)*(?:${ROLES})\\s+by\\b.*$`, 'i');
const COLLABORATOR = /(?:,|\s)\s*with\s+.*$/i;
const CONTRIBUTOR = /\((?:contributor|translator|illustrator|narrator|foreword|introduction|afterword)[^)]*\)/i;
const DEGREE = /,\s*(?:Ph\.?D|M\.?D)\b\.?/g;
const NAME_SUFFIX = /,\s*(Jr|Sr|II|III|IV)\b/g;
const NAME_SEPARATOR = /\s*[,;&]\s*(?:and\s+)?|\s+and\s+/;
const UNNAMED = /(?:^|,|\s)\s*(?:and\s+)?(?:various|others|et al)\b.*$/i;

/** True when the text before a "by" names a role other than author, as in "translated by". */
export const ENDS_WITH_ROLE = new RegExp(`\\b(?:${ROLES})\\s*$`, 'i');

/** The authors in a printed credit, or its editors when it names nobody else. */
export function parseAuthors(credit: string): string[] {
  const named = cleanText(credit)
    .replace(LEADING_EDITOR, '')
    .replace(OTHER_CREDITS, '')
    .replace(COLLABORATOR, '')
    .replace(UNNAMED, '')
    .replace(DEGREE, '')
    .replace(NAME_SUFFIX, ' $1');
  const names = named
    .split(NAME_SEPARATOR)
    .filter((name) => !CONTRIBUTOR.test(name))
    .map((name) => name.replace(/\s*\([^)]*\)/g, '').trim())
    .filter(Boolean);
  return [...new Set(names)];
}
