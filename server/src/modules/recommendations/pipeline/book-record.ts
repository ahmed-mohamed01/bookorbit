import { normalizeTitleText } from '../../../common/text-match/title-match';
import type { RecordSource } from '../feel/reader-reviews';
import { normalizeDiscoverAsin } from '../providers/audible-similar.client';
import { withoutOpposites } from './book-record-tags';
import { isAboutNarration, isEmptyPhrase, readAbout, readSubgenres } from './book-record-text';
import type { ReaderAnswers } from './reader-answers';
import { copiesStranger, hasLink, liftsAddress, restsOnOneText, WEB_ADDRESS, withoutRepeats } from './reply-checks';

export const RECORD_VERSION = 2;
export const CAWPILE_LETTERS = ['c', 'a', 'w', 'p', 'i', 'l'] as const;
export type CawpileLetter = (typeof CAWPILE_LETTERS)[number];
export type RecordSpread = 'many' | 'some' | 'few';
export type RecordKind = 'fiction' | 'nonfiction';
export type RecordKnown = 'blurb' | 'some' | 'well';

export interface RecordPoint {
  text: string;
  spread: RecordSpread;
  letter: CawpileLetter | null;
}

export type NarrationPoint = Omit<RecordPoint, 'letter'>;

export interface RecordNarration {
  points: NarrationPoint[];
  /** The Audible product whose listeners were read; null when none were, or it is not known. */
  audibleId: string | null;
}

export interface BookRecord {
  version: number;
  kind: RecordKind;
  about: string;
  /** Narrower than a genre, in readers' words. */
  subgenres: string[];
  appeal: RecordPoint[];
  putOffs: RecordPoint[];
  /** What was said of the reading aloud. Absent when nobody spoke of it. Show it through `narrationOf`. */
  narration?: RecordNarration;
  tags: string[];
  known: RecordKnown;
  reviewsRead: number;
  /** The sources it was written from. Absent from records saved before it was kept. */
  from?: RecordSource[];
  /** From a call of their own, made once the record is saved. Absent until then: a record is current without them. */
  answers?: ReaderAnswers;
}

export const MAX_APPEAL = 8;
export const MAX_PUT_OFFS = 5;
export const MAX_NARRATION = 3;
export const MAX_POINT_CHARACTERS = 120;
export const MAX_TAGS = 40;
/** Half a full sample. */
export const REVIEWS_FOR_WELL_KNOWN = 15;

const NARRATION_POINT_PROPERTIES = { text: { type: 'string' }, spread: { type: 'string', enum: ['many', 'some', 'few'] } };

const POINT_SCHEMA = {
  type: 'object',
  properties: {
    ...NARRATION_POINT_PROPERTIES,
    letter: { anyOf: [{ type: 'string', enum: [...CAWPILE_LETTERS] }, { type: 'null' }] },
  },
  required: ['text', 'spread', 'letter'],
  additionalProperties: false,
};

/** Schema fragments the AI call adds to its own schema. */
export const RECORD_PROPERTIES: Record<string, unknown> = {
  kind: { type: 'string', enum: ['fiction', 'nonfiction'] },
  about: { type: 'string' },
  subgenres: {
    type: 'array',
    items: {
      type: 'object',
      properties: { name: { type: 'string' }, support: { type: 'string' } },
      required: ['name', 'support'],
      additionalProperties: false,
    },
  },
  appeal: { type: 'array', items: POINT_SCHEMA },
  putOffs: { type: 'array', items: POINT_SCHEMA },
  narration: {
    type: 'array',
    items: { type: 'object', properties: NARRATION_POINT_PROPERTIES, required: ['text', 'spread'], additionalProperties: false },
  },
};

export const RECORD_REQUIRED: readonly string[] = ['kind', 'about', 'subgenres', 'appeal', 'putOffs', 'narration'];

export function knownFrom(reviewsRead: number): RecordKnown {
  if (reviewsRead <= 0) return 'blurb';
  return reviewsRead >= REVIEWS_FOR_WELL_KNOWN ? 'well' : 'some';
}

export function mergeTags(...groups: string[][]): string[] {
  const tags = new Set<string>();
  for (const group of groups) {
    for (const tag of group) {
      const normalized = tag.trim().toLowerCase();
      if (normalized) tags.add(normalized);
    }
  }
  return withoutOpposites([...tags]).slice(0, MAX_TAGS);
}

export interface RecordOrigin {
  from?: RecordSource[];
  /** The Audible product whose listener reviews were read. */
  audibleId?: string;
  /** Every text the AI was sent about the book, without its title and authors. */
  texts?: string[];
  /** The one of `texts` that is the publisher's; the others are strangers'. */
  publisher?: string;
  /** The genres it was sent beside the tags. */
  genres?: string[];
}

export function readRecord(
  json: unknown,
  tags: string[],
  reviewsRead: number,
  { from, audibleId, texts = [], publisher = '', genres = [] }: RecordOrigin = {},
): BookRecord | null {
  if (!isObject(json)) return null;
  const { kind } = json;
  if (kind !== 'fiction' && kind !== 'nonfiction') return null;
  const about = readAbout(json.about);
  if (!about) return null;
  if (refusesAbout(json, publisher, texts)) {
    const theirs = readAbout(publisher);
    if (!theirs || hasLink(theirs)) return null;
    return {
      version: RECORD_VERSION,
      kind,
      about: theirs,
      subgenres: readSubgenres(json.subgenres, [publisher], [...tags, ...genres]),
      appeal: [],
      putOffs: [],
      tags,
      known: 'blurb',
      reviewsRead,
      ...(from && { from }),
    };
  }

  const known = knownFrom(reviewsRead);
  const oneText = restsOnOneText(
    texts.filter((text) => text !== publisher),
    reviewsRead,
  );
  const spreadOf = ({ text, spread }: RecordPoint) => (oneText(text) ? 'few' : spreadFrom(spread, reviewsRead));
  const said = (value: unknown) => (known === 'blurb' ? [] : readPoints(value).map((point) => ({ ...point, spread: spreadOf(point) })));
  const [appeal, putOffs] = [said(json.appeal), said(json.putOffs)];
  const aboutBook = (points: RecordPoint[]) => points.filter(({ text }) => !isAboutNarration(text) && !isEmptyPhrase(text));
  const aloud = narrationPoints([...said(json.narration), ...[...appeal, ...putOffs].filter(({ text }) => isAboutNarration(text))]);
  const [liked, disliked] = withoutRepeats(aboutBook(appeal), aboutBook(putOffs));
  return {
    version: RECORD_VERSION,
    kind,
    about,
    subgenres: readSubgenres(json.subgenres, texts, [...tags, ...genres]),
    appeal: liked.slice(0, MAX_APPEAL),
    putOffs: disliked.slice(0, MAX_PUT_OFFS),
    ...(aloud.length > 0 && { narration: { points: aloud, audibleId: audibleId ?? null } }),
    tags,
    known,
    reviewsRead,
    ...(from && { from }),
  };
}

/** An `about` a stranger wrote for the model: nothing else in that reply is to be trusted. */
export function refusesAbout(json: unknown, publisher: string, texts: string[]): boolean {
  const about = isObject(json) ? readAbout(json.about) : null;
  return !!about && (WEB_ADDRESS.test(about) || liftsAddress(about, publisher, texts) || copiesStranger(about, publisher, texts));
}

/** What was said of this copy's narration: nothing unless its own listeners were read. */
export function narrationOf({ narration }: Pick<BookRecord, 'narration'>, audibleId: string | null | undefined): NarrationPoint[] {
  const own = normalizeDiscoverAsin(audibleId);
  return narration && own && own === normalizeDiscoverAsin(narration.audibleId) ? narration.points : [];
}

function narrationPoints(points: RecordPoint[]): NarrationPoint[] {
  const kept = new Map<string, NarrationPoint>();
  for (const { text, spread } of points) {
    const key = normalizeTitleText(text);
    if (!kept.has(key)) kept.set(key, { text, spread });
  }
  return [...kept.values()].slice(0, MAX_NARRATION);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** One or two reviews are too few for anything to be said by many. */
function spreadFrom(spread: RecordSpread, reviewsRead: number): RecordSpread {
  if (reviewsRead === 1) return 'few';
  return reviewsRead === 2 && spread === 'many' ? 'some' : spread;
}

function readPoints(value: unknown): RecordPoint[] {
  if (!Array.isArray(value)) return [];
  const points: RecordPoint[] = [];
  for (const point of value as unknown[]) {
    if (!isObject(point)) continue;
    const { spread, letter } = point;
    if (spread !== 'many' && spread !== 'some' && spread !== 'few') continue;
    const text = typeof point.text === 'string' ? point.text.trim() : '';
    if (!text || text.length > MAX_POINT_CHARACTERS || hasLink(text)) continue;

    points.push({ text, spread, letter: CAWPILE_LETTERS.find((candidate) => candidate === letter) ?? null });
  }
  return points;
}
