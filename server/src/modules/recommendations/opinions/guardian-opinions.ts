import { normalizeTitleText, significantTokens, tokenizeTitleText } from '../../../common/text-match/title-match';
import { stripHtml } from '../../metadata-fetch/providers/provider-utils';
import { asRecord } from '../providers/discover-source';
import { shortTitle } from './guardian-query';
import { firstAuthorTokens, type GuardianOpinion, type OpinionBook } from './opinion-sources';

const EXCERPT_LIMIT = 2_000;

function containsPhrase(text: string, phrase: string): boolean {
  return !!phrase && ` ${text} `.includes(` ${phrase} `);
}

function plainText(value: unknown): string {
  return typeof value === 'string' ? stripHtml(value).trim() : '';
}

function limitParagraph(paragraph: string, titles: string[]): string {
  if (paragraph.length <= EXCERPT_LIMIT) return paragraph;
  const step = EXCERPT_LIMIT / 2;
  for (let start = 0; start < paragraph.length; start += step) {
    const excerpt = paragraph.slice(start, start + EXCERPT_LIMIT);
    const plain = normalizeTitleText(excerpt);
    if (titles.some((title) => containsPhrase(plain, title))) return excerpt;
  }
  return '';
}

/** The price line after each book's header in a short-reviews round-up: ", £14.99, pp352 (paperback)". */
const PRICE_LINE = /,\s*£\s?\d[\d.,]*\s*,\s*pp\s?\d+(?:\s*\([^)]*\))?/g;
/** The publisher and price after each book's header in a reviews round-up: "Title by Author (Arcadia, £20)". */
const PUBLISHER_PRICE = /\s\([^()]{1,60},\s*£\s?\d[\d.,]*\)/g;
/**
 * Where the last sentence ends, so the next book's header that follows it can be cut off. Only a full stop counts,
 * as titles end in ? or ! ("How Do We Choose What to Save?"), and not one after an initial ("N.K. Jemisin").
 */
const SENTENCE_END = /(?<!\b[A-Z])\.[”"’)]?(?=\s)/g;

/** Words a title leaves in lower case, so a run of words ending in ! or ? with any other lower-case word is a sentence. */
const TITLE_SMALL_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'but',
  'by',
  'for',
  'from',
  'in',
  'nor',
  'of',
  'on',
  'or',
  'the',
  'to',
  'vs',
  'with',
]);
/** The words up to the first ! or ? at the start of the text, with any closing quote. */
const LEADING_EXCLAMATION = /^\s*[^!?]*?[!?][”"’)]?(?=\s)/;

function isSentence(text: string): boolean {
  return (text.match(/\p{L}[\p{L}'’-]*/gu) ?? []).some((word) => /^\p{Ll}/u.test(word) && !TITLE_SMALL_WORDS.has(word));
}

/**
 * Where a review's text ends before the next book's header: its last full stop, then on past any sentence ending in
 * ! or ? ("Fans will love it!"), while a header's title ending in ? or ! ("What Should We Save?") stays with the header.
 */
function reviewEnd(text: string): number {
  const end = [...text.matchAll(SENTENCE_END)].at(-1);
  let cut = end ? end.index + end[0].length : 0;
  for (let next = text.slice(cut).match(LEADING_EXCLAMATION); next && isSentence(next[0]); next = text.slice(cut).match(LEADING_EXCLAMATION)) {
    cut += next[0].length;
  }
  return cut || text.length;
}

/**
 * This book's entry in a round-up of short reviews ("In brief"), whose body runs every book together as
 * "Title Author Publisher, £price, pp pages Review." Null when the body is not laid out that way or the book has none.
 */
function roundupEntry(body: string, isThisBook: (header: string) => boolean): string | null {
  const priced = [...body.matchAll(PRICE_LINE)];
  const marks = priced.length >= 2 ? priced : [...body.matchAll(PUBLISHER_PRICE)];
  if (marks.length < 2) return null;
  let start = 0;
  for (const [index, mark] of marks.entries()) {
    const header = body.slice(start, mark.index);
    const after = mark.index + mark[0].length;
    let text = body.slice(after, marks[index + 1]?.index ?? body.length);
    if (index + 1 < marks.length) {
      const cut = reviewEnd(text);
      text = text.slice(0, cut);
      start = after + cut;
    } else {
      text = text.split('•')[0];
    }
    if (isThisBook(header)) return text.trim().slice(0, EXCERPT_LIMIT) || null;
  }
  return null;
}

/** Where a sentence may end inside a round-up header, "!" and "?" included, so a header can be read from there. */
const SENTENCE_BREAK = /[.!?][”"’)]?\s+/g;

/** True when the header, or what follows a sentence end inside it, starts with this book's title and names its author. */
function headerNamesBook(header: string, title: string, surname: string): boolean {
  const starts = [0, ...[...header.matchAll(SENTENCE_BREAK)].map((end) => end.index + end[0].length)];
  return starts.some((at) => {
    const text = normalizeTitleText(header.slice(at));
    return (text === title || text.startsWith(`${title} `)) && (!surname || containsPhrase(text, surname));
  });
}

/**
 * The books a headline reviews: its leading part before the dash, cut before each " by " and split at ":", ";" or ",",
 * so "Sunrise on the Reaping by Suzanne Collins review – The Hunger Games prequel" names only the first book.
 */
function headlineBooks(head: string, separators = /[:;,]/): Set<string> {
  const cuts = [head, ...[...head.matchAll(/\sby\s/gi)].map((by) => head.slice(0, by.index))];
  return new Set(
    cuts
      .flatMap((cut) => [cut, ...cut.split(separators)])
      .map((part) =>
        normalizeTitleText(part)
          .replace(/(?:^| )reviews?(?: roundup)?$/u, '')
          .trim(),
      )
      .filter(Boolean),
  );
}

/** True when "title by" is followed by the author's surname within a few words. */
function reviewedBy(text: string, title: string, surname: string): boolean {
  const padded = ` ${text} `;
  for (let at = padded.indexOf(` ${title} by `); at >= 0; at = padded.indexOf(` ${title} by `, at + 1)) {
    const after = padded
      .slice(at + title.length + 5)
      .split(' ')
      .slice(0, 5);
    if (after.includes(surname)) return true;
  }
  return false;
}

/** Where one title ends and the next may begin in a list or between sentences, but not after an initial ("N.K. Jemisin"). */
const ENTRY_BREAK = /(?<!\b\p{Lu})\.|[!?;:,•(“”"‘–—]/u;

/** True for the same first name, or one given as initials: "John Ronald Reuel", "J R R", "JRR" and "J" agree, "Tom" and "Toni" do not. */
function sameGivenName(left: string[], right: string[]): boolean {
  const [a, b] = [left[0], right[0]];
  if (!a || !b) return a === b;
  const initials = (names: string[]) => names.map((name) => name[0]).join('');
  return a === b || ((a.length === 1 || b.length === 1) && a[0] === b[0]) || a === initials(right) || b === initials(left);
}

/** False when a headline or entry credits the title to someone else. A headline with no "by" credits nobody. */
function creditsAuthor(text: string, title: string, author: string[]): boolean {
  const plain = ` ${normalizeTitleText(text)} `;
  if (!plain.includes(' by ')) return true;
  const at = plain.indexOf(` ${title} by `);
  if (at < 0) return false;
  const credited = plain
    .slice(at + title.length + 5)
    .split(' ')
    .slice(0, 5);
  const surname = credited.indexOf(author.at(-1)!);
  return surname >= 0 && sameGivenName(credited.slice(0, surname), author.slice(0, -1));
}

/** The book's names, and what counts as listing it as reviewed outside a headline. */
function listingRules(book: OpinionBook) {
  const wanted = normalizeTitleText(book.title);
  const author = firstAuthorTokens(book.author);
  const surname = author.at(-1) ?? '';
  const short = surname ? shortTitle(book.title) : null;
  const main = short ? normalizeTitleText(short.main) : '';
  // Only a subtitle that merely describes the book ("A Novel") leaves the main part a full name for it. Otherwise the
  // main part may be the first book of a series ("The Hunger Games: Mockingjay").
  const ownName = short && !short.subtitleWords.length ? main : null;
  // "Title by Author" must open a sentence or list entry, or a longer title that ends the same way would pass for it.
  const opensWithOwnName = (text: string) => {
    const plain = normalizeTitleText(text);
    return !!ownName && plain.startsWith(`${ownName} by `) && creditsAuthor(text, ownName, author);
  };
  const credited = (text: string) =>
    !!surname && (reviewedBy(normalizeTitleText(text), wanted, surname) || text.split(ENTRY_BREAK).some(opensWithOwnName));
  // Outside the headline the book must be listed as reviewed: "Title by Author" anywhere, or a text that opens "Author's Title".
  // Further in, "in Author's Title" only names it in passing, as a review of another book does.
  const listsBook = (text: string) => {
    const plain = `${normalizeTitleText(text)} `;
    return credited(text) || (!!surname && [author.join(' '), surname].some((name) => plain.startsWith(`${name} s ${wanted} `)));
  };
  return { wanted, author, surname, short, main, ownName, opensWithOwnName, listsBook };
}

/**
 * Saved Guardian reviews without those an older rule matched on a passing "in Author's Title". A new search never removes them,
 * so each is judged again by its own saved headline and text; one that may be about the book stays.
 */
export function withoutPassingMentions(saved: GuardianOpinion[], book: OpinionBook): GuardianOpinion[] {
  if (!saved.length) return saved;
  const { wanted, surname, short, main, listsBook } = listingRules(book);
  const names = [wanted, ...(short ? [main, normalizeTitleText(short.subtitle)] : [])];
  return saved.filter(({ review, excerpt }) => {
    if (review.source !== 'guardian' || review.excerpt || !surname) return true;
    const headline = normalizeTitleText(review.title);
    if (names.some((name) => containsPhrase(headline, name))) return true;
    return !containsPhrase(normalizeTitleText(excerpt), `${surname} s ${wanted}`) || listsBook(excerpt);
  });
}

export function guardianOpinions(rows: unknown[], book: OpinionBook): GuardianOpinion[] {
  const { wanted, author, surname, short, main, ownName, opensWithOwnName, listsBook } = listingRules(book);
  const needsSurname = significantTokens(tokenizeTitleText(wanted)).length <= 2 || wanted.length <= 12;
  const names = ownName ? [wanted, ownName] : [wanted];
  const mentionsBook = (head: string, context: string, summary: string) => {
    const books = headlineBooks(head);
    const namesAuthor = containsPhrase(normalizeTitleText(context), surname);
    if (books.has(wanted)) return !needsSurname || namesAuthor;
    if (!short || !namesAuthor) return false;
    const said = new Set(normalizeTitleText(summary).split(' '));
    const says = (words: string[]) => words.every((word) => said.has(word));
    const subtitle = normalizeTitleText(short.subtitle);
    // Not split at a colon: "Mistborn: Shadows of Self" and "Morning Star: The Red Rising Saga" are other books of the series.
    const unsplit = headlineBooks(head, /[;,]/);
    // One part of the title is enough only when the headline or standfirst also has the other part's words.
    return (
      (unsplit.has(main) && says(short.subtitleWords) && creditsAuthor(head, main, author)) ||
      (!!short.subtitleWords.length && unsplit.has(subtitle) && says(short.mainWords) && creditsAuthor(head, subtitle, author))
    );
  };
  // A round-up gives each book an entry that opens "Title by Author (Publisher, £price)", so a paragraph opening that
  // way is this book's own review; one that names it further in may be about several books.
  const opensEntry = (text: string) => {
    const plain = normalizeTitleText(text);
    return (plain.startsWith(`${wanted} by `) && reviewedBy(plain, wanted, surname)) || opensWithOwnName(text);
  };
  const namesBook = (header: string) =>
    headerNamesBook(header, wanted, surname) ||
    // The author must follow a short name at once, or the header is for a longer title that starts with it.
    (!!ownName && [`${ownName} ${author[0]}`, `${ownName} by ${author[0]}`].some((start) => headerNamesBook(header, start, surname)));
  const found = new Map<string, GuardianOpinion>();

  for (const row of rows) {
    const article = asRecord(row);
    const fields = asRecord(article?.fields);
    const title = plainText(article?.webTitle);
    const publishedAt = article?.webPublicationDate;
    const url = typeof article?.webUrl === 'string' ? URL.parse(article.webUrl) : null;
    if (
      !url ||
      url.origin !== 'https://www.theguardian.com' ||
      url.username ||
      url.password ||
      !title ||
      typeof publishedAt !== 'string' ||
      !Number.isFinite(Date.parse(publishedAt))
    )
      continue;

    const trail = plainText(fields?.trailText);
    const paragraphs =
      typeof fields?.bodyText === 'string'
        ? fields.bodyText
            .split(/\r?\n+/)
            .map(plainText)
            .filter(Boolean)
        : [];
    const headlineContext = `${title} ${trail} ${paragraphs.slice(0, 2).join(' ')}`;
    const head = title.split(/\s[–-]\s/)[0] ?? '';
    const mentions = paragraphs.findIndex((paragraph) => listsBook(paragraph));
    const headlineMatches = mentionsBook(head, headlineContext, `${title} ${trail}`);
    const trailMatches = listsBook(trail);
    const body = paragraphs.join(' ');
    const entry = roundupEntry(body, namesBook);
    if (!headlineMatches && !trailMatches && mentions < 0 && !entry) continue;
    // A headline naming several books ("In brief: A, B, C – review") is a round-up whose standfirst covers them all.
    const listsSeveral = /[,;]/.test(head);
    if (!headlineMatches && !entry) {
      // Named only in the text: a review of one other book ("Project Hail Mary by Andy Weir review") mentions it in passing,
      // and so does a short-reviews round-up in which it has no entry of its own.
      const reviewsAnother = !listsSeveral && /\sby\s|\sreview$/i.test(head.trim());
      if (reviewsAnother || (body.match(PRICE_LINE)?.length ?? 0) >= 2) continue;
    }

    const mentionText =
      mentions >= 0
        ? limitParagraph(paragraphs[mentions].length < 250 ? paragraphs.slice(mentions, mentions + 2).join('\n\n') : paragraphs[mentions], names)
        : '';
    const ownEntry = !!surname && mentions >= 0 && opensEntry(paragraphs[mentions]) ? mentionText || null : null;
    const excerpt = entry
      ? entry
      : mentions >= 0
        ? mentionText
        : headlineMatches
          ? [trail, ...paragraphs].filter(Boolean).join('\n\n').slice(0, EXCERPT_LIMIT)
          : limitParagraph(trail, names);
    const rawStars = fields?.starRating;
    const stars = typeof rawStars === 'number' || typeof rawStars === 'string' ? Number(rawStars) : NaN;
    found.set(url.href, {
      review: {
        source: 'guardian',
        title,
        url: url.href,
        // Stars rate the one book a headline reviews, never a round-up or another book.
        stars: headlineMatches && !listsSeveral && Number.isFinite(stars) && stars > 0 && stars <= 5 ? stars : null,
        publishedAt,
        // A round-up's standfirst lists every book in it, so it only describes this one in a review of this book alone.
        excerpt: entry ?? ownEntry ?? (headlineMatches && !listsSeveral ? trail || null : null),
      },
      excerpt,
    });
    if (found.size === 2) break;
  }
  return [...found.values()];
}
