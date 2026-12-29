import { parseSeriesIndex } from '@bookorbit/types';

import { containsWord, normalizeTitleText } from '../../../common/text-match/title-match';
import { COMPANION_TITLE_PATTERN } from '../discover.constants';
import { seriesToken, stripBracketedParts, VOLUME_NUMBER, volumeNumber, workTitleParts } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';

const GRAPHIC_AUDIO = /\bgraphic\s*audio\b/i;
const PLAIN_SUBTITLE = /^a (?:novel|memoir)$/;
/** One recording or volume of several, with a number that says nothing about the series. */
const INSTALLMENT = /\b(?:part|act|season|episode|disc)\s+(?:\d+|[ivx]+|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi;
const ONLY_A_NUMBER = /^\W*(\d+|[ivx]+)\W*$/i;
const TRAILING_NUMBER = /^(.*\S)\s+(\d+)$/;

interface Volume {
  /** What it is a volume of, or '' when the text does not say. */
  of: string;
  number: string;
}

function seriesName(text: string): string {
  const name = text.replace(/^[\s,:;(\u2013\u2014-]+|[\s,:;(\u2013\u2014-]+$/g, '');
  // "A Progression Fantasy Epic, Book 6" describes the book, it names no series.
  return /^an?\s/i.test(name) ? '' : seriesToken(stripBracketedParts(name));
}

function volumesIn(text: string): Volume[] {
  return [...text.matchAll(VOLUME_NUMBER)].map((match) => {
    const before = text.slice(0, match.index);
    const [, after] = /^\s*(?:of|in)\s+(\D[^,:;()]*)/i.exec(text.slice(match.index + match[0].length)) ?? [];
    const front = before.lastIndexOf('(') > before.lastIndexOf(')') ? before.slice(before.lastIndexOf('(') + 1) : before;
    return { of: seriesName(after ?? front), number: volumeNumber(match[1]) };
  });
}

function subtitleVolumes(subtitle: string): Volume[] {
  const bare = ONLY_A_NUMBER.exec(subtitle);
  if (bare) return [{ of: '', number: volumeNumber(bare[1]) }];
  const trailing = TRAILING_NUMBER.exec(subtitle);
  return [...volumesIn(subtitle), ...(trailing ? [{ of: seriesName(trailing[1]), number: trailing[2] }] : [])];
}

function titleParts(title: string) {
  const parts = workTitleParts(title);
  const subtitle = parts.bare ? '' : parts.full.slice(parts.main.length).trim();
  return PLAIN_SUBTITLE.test(subtitle) ? { full: parts.main, main: parts.main, subtitle: '' } : { ...parts, subtitle };
}

/** The store's title is the own one, or shorter by a subtitle the store gives apart. A longer one may be another book. */
function sameTitle(found: DiscoverTitle, own: string): boolean {
  const left = titleParts(found.title);
  const right = titleParts(own);
  if (left.full === right.full) return true;
  return !left.subtitle && left.full === right.main && containsWord(normalizeTitleText(found.subtitle ?? ''), right.subtitle);
}

function volumesAgree(found: DiscoverTitle, own: string): boolean {
  const ownVolumes = volumesIn(own);
  const listed = found.series.flatMap(({ name, index }) => {
    const number = parseSeriesIndex(index);
    return number === null ? [] : [{ of: seriesName(name), number: String(Number(number)) }];
  });
  const stated = [...volumesIn(found.title), ...subtitleVolumes(found.subtitle ?? ''), ...listed];

  const names = new Set(['', titleParts(own).full, seriesToken(stripBracketedParts(own))]);
  const unbracketed = volumesIn(stripBracketedParts(own))[0];
  if (unbracketed) names.add(unbracketed.of);
  const ownVolume = ownVolumes.find(({ of }) => names.has(of))?.number;
  const ofAnotherSeries = (number: string) => listed.some((entry) => entry.number === number && !names.has(entry.of));

  const contradicts = ({ of, number }: Volume) => {
    if (number.includes('-')) return true;
    if (!names.has(of)) return ownVolumes.some((volume) => volume.of === of && volume.number !== number);
    return number !== (ownVolume ?? '1') && !(of === '' && ofAnotherSeries(number));
  };
  if (stated.some(contradicts)) return false;
  return ownVolume === undefined || ownVolume === '1' || stated.some(({ number }) => number === ownVolume);
}

/**
 * Whether a store's title is the reader's book. Stricter than the title match, which takes "Title: Book 6" or
 * "Title: Another Tale" for "Title" when the store lists nothing closer. When unsure it says no.
 */
export function isOwnBook(found: DiscoverTitle, own: string): boolean {
  const text = `${found.title} ${found.subtitle ?? ''}`;
  if ([COMPANION_TITLE_PATTERN, GRAPHIC_AUDIO].some((pattern) => pattern.test(text) && !pattern.test(own))) return false;
  const ownWords = normalizeTitleText(own);
  if ([...text.matchAll(INSTALLMENT)].some(([installment]) => !containsWord(ownWords, normalizeTitleText(installment)))) return false;
  return sameTitle(found, own) && volumesAgree(found, own);
}
