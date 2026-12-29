import { mainTitlePart, normalizeTitleText } from '../../../common/text-match/title-match';
import { parseAuthors } from '../lists/list-authors';
import { stripBracketedParts, VOLUME_NUMBER } from '../pipeline/work-identity';

const APOSTROPHES = /['’‘ʼ`´]/g;
const LEADING_ARTICLE = /^(?:a|an|the)-(?=.)/;
/** ", Series Book 1", ", Part 2", " Vol. 3" or " #4" at the end. Without a comma "Book 2" can belong to the title. */
const VOLUME_TAIL = new RegExp(`(?:,[^,]*|\\s(?=vol|#))(?:${VOLUME_NUMBER.source})$`, 'i');
/** Letters that Unicode does not take apart into a plain one and a mark. */
const PLAIN_LETTERS: Record<string, string> = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** The main title without its article and then with it; without an article, the main title and then the whole. */
export function kirkusPaths(title: string, author: string): string[] {
  const { main, whole } = titleSlugs(title);
  const writer = slug(parseAuthors(author)[0] ?? author).replace(/(?<![^-])([a-z])-(?=[a-z](?:-|$))/g, '$1');
  if (!main || !writer) return [];
  const short = main.replace(LEADING_ARTICLE, '');
  return [short, short === main ? whole : main].map((name) => `/book-reviews/${writer}/${name}/`);
}

export function bookMarksPaths(title: string, author: string): string[] {
  const { main, whole } = titleSlugs(title);
  return main && slug(author) ? [whole, main].map((name) => `/reviews/${name}/`) : [];
}

function titleSlugs(title: string): { main: string; whole: string } {
  const text = stripBracketedParts(title).trim();
  const mainPart = mainTitlePart(text);
  const subtitle = text.slice(mainPart.length);
  const main = slug(mainPart.replace(VOLUME_TAIL, ''));
  // A subtitle with a volume number names the series.
  const rest = subtitle.search(VOLUME_NUMBER) < 0 ? slug(subtitle) : '';
  return { main, whole: main && rest ? `${main}-${rest}` : main };
}

/** Empty for a name in another script, whose spelling in an address cannot be known. */
function slug(text: string): string {
  const words = normalizeTitleText(text.replace(APOSTROPHES, '')).replace(/[øæœßłđðþı]/g, (letter) => PLAIN_LETTERS[letter]);
  return /^[a-z0-9 ]+$/.test(words) ? words.replaceAll(' ', '-') : '';
}
