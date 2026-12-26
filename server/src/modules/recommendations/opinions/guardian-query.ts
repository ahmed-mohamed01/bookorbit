import { normalizeTitleText, significantTokens, tokenizeTitleText } from '../../../common/text-match/title-match';
import { authorSurname, type OpinionBook } from './opinion-sources';

/** Words a subtitle uses to say what kind of book it is, so "A Novel" or "Book One" is never taken for a title. */
const DESCRIPTIVE_WORDS = new Set(
  (
    'a an novel novella memoir story stories tale tales essays poem poems book books volume vol part collection edition ' +
    'one first new history biography thriller mystery'
  ).split(' '),
);
/** Words for a later volume or a whole series, where the part before the colon alone is the first book's title. */
const OTHER_VOLUME =
  /^(?:(?!0*1$)\d+|two|three|four|five|six|seven|eight|nine|ten|second|third|fourth|fifth|i{2,3}|iv|vi{0,3}|ix|x|sequel|prequel|trilogy|series|saga|omnibus|boxset|complete)$/;

/** How a title with a subtitle may be shortened. */
export interface ShortTitle {
  main: string;
  subtitle: string;
  /** The words of each part that tell this book from others. A subtitle with none only describes the book. */
  mainWords: string[];
  subtitleWords: string[];
}

/** Null for a title with no subtitle, or one whose subtitle only says it is a later volume or a set: those go by the full title alone. */
export function shortTitle(title: string): ShortTitle | null {
  // "Re:Zero" is one name, not a title and its subtitle.
  const colon = title.search(/:\s/);
  if (colon <= 0) return null;
  const main = title.slice(0, colon).trim();
  const subtitle = title.slice(colon + 1).trim();
  const words = (part: string) => significantTokens(tokenizeTitleText(normalizeTitleText(part)));
  const mainWords = words(main);
  if (!mainWords.length || !words(subtitle).length) return null;
  const subtitleWords = words(subtitle).filter((word) => !DESCRIPTIVE_WORDS.has(word) && !/^\d+$/.test(word) && !OTHER_VOLUME.test(word));
  // Read from every word, as the telling ones leave out a single letter such as "V".
  const otherVolume = normalizeTitleText(subtitle)
    .split(' ')
    .some((word) => OTHER_VOLUME.test(word));
  if (!subtitleWords.length && otherVolume) return null;
  return { main, subtitle, mainWords, subtitleWords };
}

/** The Guardian answers 400 to a quoted phrase holding a colon, bracket, slash or the like; a space matches the same words. */
function phrase(text: string): string {
  const words = text
    .replace(/[^\p{L}\p{M}\p{N}'’&?.,-]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  return `"${words}"`;
}

/**
 * The Guardian search for a book's reviews. Critics leave a long subtitle out, so a title with one is searched by its
 * short names, together with the author because a short name alone finds other books.
 */
export function guardianReviewQuery({ title, author }: OpinionBook): string {
  const short = shortTitle(title);
  const surname = authorSurname(author);
  if (!short || !surname) return phrase(title);
  const names = short.subtitleWords.length ? `(${phrase(short.main)} OR ${phrase(short.subtitle)})` : phrase(short.main);
  return `${names} AND ${phrase(surname)}`;
}
