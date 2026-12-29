import { parseSeriesIndex, type MetadataCandidate } from '@bookorbit/types';

import { normalizeTitleText } from '../../../common/text-match/title-match';
import { authorToken, sameWork, seriesToken, workTitleParts, type WorkRef } from '../pipeline/work-identity';

export interface WebMatchOptions {
  series?: string | null;
}

const VOLUME_WORD =
  /^(?:books?|vols?|volumes?|parts?|arcs?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|[ivxlcdm]+|\d+(?:st|nd|rd|th)?)$/i;

const VOLUME_RANGE = /\b(?:books|volumes)\s+(\w+)\s*(?:[-\u2013\u2014&]|to|through|and)\s*(\w+)/i;
const COLLECTION = /\bcollections?\b|\bbox(?:ed)?[\s-]*sets?\b|\bomnibus\b/i;
const NUMBER_PAIRS = /(?:m[ae]n|wom[ae]n|f[eo]{2}t|t[eo]{2}th|(?:m|l)(?:ouse|ice)|goose|geese)$/;

export function oneLetter(left: string, right: string): boolean {
  if (left.length > right.length) return oneLetter(right, left);
  if (right.length - left.length > 1 || left === right) return false;
  let at = 0;
  while (at < left.length && left[at] === right[at]) at++;
  return (
    left.slice(at + Number(left.length === right.length)) === right.slice(at + 1) &&
    /\p{L}/u.test(right[at]) &&
    (left.length !== right.length || /\p{L}/u.test(left[at]))
  );
}

function letterCount(text: string): number {
  return text.replace(/[^\p{L}]/gu, '').length;
}

function titleTypo(left: string, right: string): boolean {
  const a = left.split(' ');
  const b = right.split(' ');
  if (a.length !== b.length || Math.min(letterCount(left), letterCount(right)) < 12) return false;
  const differences = a.flatMap((word, index) => (word === b[index] ? [] : [[word, b[index]]]));
  const [oldWord, newWord] = differences[0] ?? [];
  if (differences.length !== 1 || letterCount(oldWord) < 4 || letterCount(newWord) < 4) return false;
  if (VOLUME_WORD.test(oldWord) || VOLUME_WORD.test(newWord)) return false;
  if (oldWord === `${newWord}s` || newWord === `${oldWord}s` || (NUMBER_PAIRS.test(oldWord) && NUMBER_PAIRS.test(newWord))) return false;
  return oneLetter(oldWord, newWord);
}

const people = (authors: string[] = []) => authors.map(authorToken).filter(Boolean);

function commonAuthors(candidates: MetadataCandidate[]): string[] {
  return people(candidates[0]?.authors).filter((author) => candidates.every((candidate) => people(candidate.authors).includes(author)));
}

export function exactWebTitle(title: string, candidate: string): boolean {
  const wanted = workTitleParts(title);
  const found = workTitleParts(candidate.replace(/[\s:,-]+a novel$/i, ''));
  return wanted.full === found.full && wanted.volume === found.volume;
}

export function webCandidates(book: WorkRef, candidates: MetadataCandidate[], { series }: WebMatchOptions): MetadataCandidate[] {
  const wanted = workTitleParts(book.title);
  const titles = candidates.filter(({ title = '' }) => workTitleParts(title).volume === wanted.volume);
  const fullTitle = ({ title = '' }: MetadataCandidate) => workTitleParts(title.replace(/[\s:,-]+a novel$/i, '')).full;
  const exact = titles.filter((candidate) => exactWebTitle(book.title, candidate.title!));
  const authors = people(book.authors);
  const namedSeries = series ? seriesToken(series) : '';
  if (!authors.length) {
    const articleSeries = normalizeTitleText(series ?? '');
    const compatible = exact.filter(({ seriesName }) => {
      if (!articleSeries || !seriesName) return true;
      const candidateSeries = normalizeTitleText(seriesName);
      if (!candidateSeries) return false;
      return ` ${candidateSeries} `.includes(` ${articleSeries} `) || ` ${articleSeries} `.includes(` ${candidateSeries} `);
    });
    const inSeries = namedSeries ? compatible.filter((candidate) => seriesToken(candidate.seriesName ?? '') === namedSeries) : [];
    if (inSeries.length) return commonAuthors(inSeries).length || inSeries.length === 1 ? inSeries : [];
    return wanted.full.includes(' ') && commonAuthors(exact).length ? compatible : [];
  }

  const seriesOnly = !!series && normalizeTitleText(series) === normalizeTitleText(book.title);
  const same = titles.filter((candidate) => {
    if (!sameWork(book, { title: candidate.title!, authors: candidate.authors ?? [] })) return false;
    if (exact.includes(candidate)) return true;
    if (!wanted.bare) return false;
    const index = parseSeriesIndex(candidate.seriesIndex);
    return !seriesOnly || ((index == null || Number(index) === 1) && !isCollection(candidate));
  });
  if (same.length) return same;
  const close = titles.filter((candidate) => {
    const credited = people(candidate.authors);
    return exact.includes(candidate)
      ? credited.some((author) => authors.some((name) => Math.min(letterCount(author), letterCount(name)) >= 6 && oneLetter(author, name)))
      : credited.some((author) => authors.includes(author)) && titleTypo(normalizeTitleText(book.title), normalizeTitleText(candidate.title ?? ''));
  });
  return commonAuthors(close).length && new Set(close.map(fullTitle)).size === 1 ? close : [];
}

function isCollection({ title = '', subtitle = '' }: MetadataCandidate): boolean {
  const text = `${title} ${subtitle ?? ''}`;
  const range = VOLUME_RANGE.exec(text);
  return COLLECTION.test(text) || (!!range && VOLUME_WORD.test(range[1]) && VOLUME_WORD.test(range[2]));
}

export function firstSeriesCandidates(series: string, authors: string[], candidates: MetadataCandidate[], entryTitle?: string): MetadataCandidate[] {
  const wanted = seriesToken(series);
  const matching = candidates.filter((candidate) => seriesToken(candidate.seriesName ?? '') === wanted && !isCollection(candidate));
  const first = (candidate: MetadataCandidate) => Number(parseSeriesIndex(candidate.seriesIndex)) === 1;
  const names = people(authors);
  const byAuthor = matching.filter((candidate) => people(candidate.authors).some((author) => names.includes(author)));
  if (names.length && byAuthor.some(first)) return byAuthor.filter(first);

  const fullName = normalizeTitleText(series);
  const alias = matching.filter((candidate) => normalizeTitleText(candidate.seriesName ?? '') === fullName);
  if (!entryTitle || !(normalizeTitleText(entryTitle) === fullName || alias.some(({ title }) => title && exactWebTitle(entryTitle, title))))
    return [];
  const volumes = new Set(alias.map((candidate) => parseSeriesIndex(candidate.seriesIndex)).filter((index) => index != null));
  return volumes.size >= 2 && commonAuthors(alias).length ? alias.filter(first) : [];
}

export function agreedFirstTitle(candidates: MetadataCandidate[]): MetadataCandidate[] {
  const editions = new Map<string, MetadataCandidate[]>();
  for (const candidate of candidates) {
    const title = workTitleParts(candidate.title!).full;
    const same = editions.get(title) ?? [];
    same.push(candidate);
    editions.set(title, same);
  }
  const votes = (group: MetadataCandidate[]) => new Set(group.map(({ provider }) => provider)).size;
  return [...editions.entries()].sort(([a, left], [b, right]) => votes(right) - votes(left) || a.localeCompare(b))[0]?.[1] ?? [];
}
