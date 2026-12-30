import { containsWord } from '../../../common/text-match/title-match';
import { authorSurname, firstAuthorTokens } from '../opinions/opinion-sources';
import { volumeNumber, workKey } from '../pipeline/work-identity';

export interface ReviewBook {
  title: string;
  author: string;
  seriesName?: string | null;
}

interface Name {
  text: string;
  show: string;
  n: string | null;
  how?: 'attached' | 'marker';
  written?: string;
  decimal?: string;
  lead?: true;
  full?: true;
}

interface Series {
  name: string;
  n: string | null;
  decimal?: string;
}

interface BookIdentity {
  names: Name[];
  series: Series | null;
  number: string | null;
  canon: string;
}

interface Credit {
  full: string;
  last: string;
  given: string[];
}

const MARKED_NUMBERS = [
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
];
const ROMAN = /^(?:ii|iii|iv|v|vi|vii|viii|ix|x)$/;
const NUMBER = `\\d{1,4}|${MARKED_NUMBERS.join('|')}|[IVX]{1,4}`;
const MARKER = new RegExp(`(?:\\b(?:book|volume|vol|bk)\\b\\.?\\s*#?\\s*|#\\s*)(${NUMBER})\\b(?:\\s+of\\s+(?:the\\s+)?([^,:;()\\[\\]]+))?`, 'i');
const BRACKETS = /\(([^()]*)\)|\[([^[\]]*)\]|\{([^{}]*)\}/;
const EDITION_WORD =
  /^(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|tenth|twentieth|anniversary|revised|expanded|updated|special|deluxe|library|collectors|illustrated|international|complete|definitive|new|unabridged|abridged|and)$/;
const NOISE =
  /\b(?:edition|unabridged|abridged|adaptation|audiobook|omnibus|collection|box(?:ed)? set|set of \d+|publishers pack|books? \d+\s*(?:-|to)\s*\d+)\b/;
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'from', 'by', 'is', 'it', 'as', 's']);
const SERIES_WORD = /^(?:series|saga|trilogy|duology|quartet|cycle|books|novels|universe|sequels?)$/;
const UNIT = /^(?:stars?|points?|pages?|chapters?|words?|seconds?|minutes?|mins?|hours?|hrs?|times?|books|percent|days?|weeks?|months?|years?|ago)$/;
const RANKED_NOUN = /^(?:books?|favou?rites?|reads?|novels?|fantasy|picks?)$/;
const VOLUME_MARKER = /^(?:books?|vol|volumes?|bk|part|number)$/;
const REQUEST = /\b(?:books? like|similar to|looking for(?!\s+thoughts\s+on\b)|suggest me|recommend me)\b/i;
const PEN_NAMES = /(?:^|\s+)aka(?=\s|$)/i;
const ARTICLE = /^(?:a|an|the) /;
const WRITTEN_ARTICLE = /^[^\p{L}\p{M}\p{N}]*(?:a|an|the)\s+/iu;
const SENTENCE_END = /[.!?\r\n\u2028\u2029]/;

export function writtenReviewKey(book: ReviewBook): string {
  return workKey({ title: book.title, authors: [book.author] });
}

export function reviewKey(book: ReviewBook): string {
  return writtenReviewKey({ ...book, title: bookIdentity(book.title).canon });
}

export function reviewBook(book: ReviewBook) {
  const identity = bookIdentity(book.title, book.seriesName);
  const authors = credits(book.author);
  const givenSeries = book.seriesName ? seriesNameToken(stripBrackets(book.seriesName).text) : '';
  const seriesIsDistinct = !!book.seriesName && !identity.names.some(({ text }) => seriesNameToken(text) === givenSeries);
  const fullTitleIsSeries = givenSeries && identity.names.some(({ full, text }) => full && withoutArticles(text) === withoutArticles(givenSeries));
  const commentVolume = identity.number ?? (fullTitleIsSeries ? '1' : null);
  const evidenceSeries = book.seriesName ? givenSeries : identity.series?.name;
  const seriesAlias = identity.names.some(({ text, lead, full }) => !lead && !full && seriesNameToken(text) !== evidenceSeries)
    ? evidenceSeries
    : undefined;
  const evidence = (text: string) => ({
    author: authorEvidence(text, authors),
    series: seriesEvidence(text, identity.names, evidenceSeries),
  });

  return {
    searchText: searchText(book, identity.names),
    volume: identity.number,
    withoutNames: (title: string) => withoutNames(title, identity.names, ' | '),
    withoutCredits: (title: string) => withoutCredits(title, authors),
    scanTitle: (title: string) => scanTitle(identity, title, authors, seriesIsDistinct, seriesAlias),
    evidence,
    acceptsComment: (body: string) => commentMatches(identity, body, commentVolume),
  };
}

function fold(text: string): string {
  return text
    .replace(/['’]/g, '')
    .normalize('NFKD')
    .replace(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{Mn}+/gu, '$1');
}

function normalize(text: string): string {
  return fold(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function words(text: string): string {
  return normalize(text).replace(ARTICLE, '');
}

function withoutArticles(text: string): string {
  return words(text)
    .split(' ')
    .filter((word) => !/^(?:a|an|the)$/.test(word))
    .join(' ');
}

function seriesNameToken(text: string): string {
  return words(text).replace(/ (?:series|saga|trilogy|duology|cycle|chronicles)$/, '');
}

function readNumber(text: string): string {
  if (text.includes('.')) return text;
  const index = MARKED_NUMBERS.indexOf(text.toLowerCase());
  return index >= 0 ? String(index + 1) : volumeNumber(text);
}

function stripBrackets(title: string) {
  let number: string | null = null;
  let series: string | null = null;
  let text = title;
  for (let bracket = BRACKETS.exec(text); bracket; bracket = BRACKETS.exec(text)) {
    const part = bracket[1] ?? bracket[2] ?? bracket[3];
    const marker = /^\s*\d+\s+of\s+\d+\s*$/i.test(part) ? null : MARKER.exec(part);
    if (marker && number === null) {
      number = readNumber(marker[1]);
      const before = part
        .slice(0, marker.index)
        .replace(/[\s,;:-]+$/, '')
        .trim();
      series = (marker[2] || before).trim() || null;
    }
    text = text.slice(0, bracket.index) + ' ' + text.slice(bracket.index + bracket[0].length);
  }
  return {
    text: text
      .replace(/\s+/g, ' ')
      .replace(/\s+([,:;])/g, '$1')
      .trim(),
    number,
    series,
  };
}

function stripEdition(title: string): string {
  const parts = title.split(/\s+/);
  if (!/^edition$/i.test(parts.at(-1) ?? '')) return title;
  parts.pop();
  while (parts.length > 1 && EDITION_WORD.test(normalize(parts.at(-1)!))) parts.pop();
  return parts.join(' ').replace(/[\s,:;-]+$/, '');
}

function leadName(text: string): string {
  const tokens = text.split(' ');
  if (tokens.length < 6) return text;
  let significant = 0;
  for (const [index, word] of tokens.entries()) {
    if (!STOP.has(word) && ++significant === 3) return tokens.slice(0, index + 1).join(' ');
  }
  return text;
}

function addName(names: Name[], show: string, n: string | null, how?: Name['how'], written = show): void {
  const text = words(show);
  if (text && !names.some((name) => name.text === text)) {
    names.push({ text, show: show.replace(WRITTEN_ARTICLE, ''), n, how, written: written.replace(WRITTEN_ARTICLE, '') });
  }
}

function markNames(names: Name[], n: string): void {
  for (const name of names) {
    name.n = n;
    name.how = 'marker';
  }
}

function parseNames(title: string, givenSeries: string) {
  const bracketed = stripBrackets(title);
  const segments = stripEdition(bracketed.text)
    .split(/\s*:\s*|\s+[-\u2013\u2014]\s+/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const names: Name[] = [];
  let series: Series | null = bracketed.series ? { name: seriesNameToken(bracketed.series), n: bracketed.number } : null;
  let loose = bracketed.series ? null : bracketed.number;
  for (const [index, segment] of segments.entries()) {
    const marker = MARKER.exec(segment);
    if (!marker) {
      if (index > 0 && (NOISE.test(normalize(segment)) || /^(?:a|an)\s/i.test(segment))) continue;
      const attached = /^(.*\p{L}.*?)(?:\s+|-)(\d{1,4}(?:\.\d+)?|II|III|IV|V|VI|VII|VIII|IX|X)$/u.exec(segment);
      if (attached) addName(names, attached[1], readNumber(attached[2]), 'attached', segment);
      else addName(names, segment, null);
      continue;
    }

    const decimalTail = /^\.\d+$/.exec(segment.slice(marker.index + marker[0].length))?.[0];
    const n = decimalTail && /^\d+$/.test(marker[1]) ? `${marker[1]}${decimalTail}` : readNumber(marker[1]);
    const before = segment
      .slice(0, marker.index)
      .replace(/[\s,;-]+$/, '')
      .trim();
    const of = marker[2]?.trim();
    if (of) {
      series = { name: seriesNameToken(of), n };
      if (before) addName(names, before, null);
    } else if (!before) {
      if (names.length === 1) {
        names[0].n ??= n;
        names[0].how ??= 'marker';
      } else loose = n;
    } else if (index === 0) {
      addName(names, before, n, 'marker');
    } else if (
      /^vol/i.test(marker[0]) ||
      (givenSeries && withoutArticles(givenSeries) === withoutArticles([...names.map(({ text }) => text), before].join(' ')))
    ) {
      markNames(names, n);
      addName(names, before, n, 'marker');
    } else {
      series = { name: seriesNameToken(before), n };
    }
  }
  return { names, series, loose };
}

function useSeries(parsed: ReturnType<typeof parseNames>, givenSeries: string): void {
  const { names, series, loose } = parsed;
  const matchingName = names.find((name) => seriesNameToken(name.text) === givenSeries);
  if (withoutArticles(givenSeries) !== withoutArticles(names.map(({ text }) => text).join(' '))) {
    const n = names.find((name) => name.n !== null)?.n ?? loose ?? series?.n ?? null;
    if (matchingName && names.length > 1 && n !== null && n !== '1') {
      names.splice(names.indexOf(matchingName), 1);
      for (const name of names) name.n = null;
      parsed.series = { name: givenSeries, n };
      parsed.loose = null;
    } else if (!matchingName && !series) {
      const marked = names.filter(({ how }) => how === 'marker');
      parsed.series = { name: givenSeries, n: marked[0]?.n ?? loose };
      for (const name of marked) name.n = null;
      parsed.loose = null;
    }
  }
  if (!names.some((name) => name.n !== null) && parsed.loose === null) {
    for (const name of names) {
      if (seriesNameToken(name.text) === givenSeries) name.n = '1';
    }
  }
}

function bookIdentity(title: string, seriesName?: string | null): BookIdentity {
  const givenSeries = seriesName ? seriesNameToken(stripBrackets(seriesName).text) : '';
  const parsed = parseNames(title, givenSeries);
  for (const name of parsed.names) {
    if (name.n?.includes('.')) {
      name.decimal = name.n;
      name.n = null;
    } else if (parsed.loose?.includes('.')) {
      name.decimal = parsed.loose;
    }
  }
  if (parsed.loose?.includes('.')) parsed.loose = null;
  if (parsed.series?.n?.includes('.')) {
    parsed.series.decimal = parsed.series.n;
    parsed.series.n = null;
  }
  if (givenSeries) useSeries(parsed, givenSeries);
  const { names, series, loose } = parsed;
  const own = names.find((name) => name.n !== null)?.n ?? null;
  const number = own ?? loose ?? series?.n ?? null;
  const real = names.map(({ text }) => text);
  const first = names[0];
  if (first) {
    const lead = leadName(first.text);
    if (lead !== first.text) {
      const lastWord = [...first.show.matchAll(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’]*/gu)][lead.split(' ').length - 1];
      const show = lastWord ? first.show.slice(0, lastWord.index + lastWord[0].length) : first.show;
      names.push({ text: lead, show, n: first.n, decimal: first.decimal, lead: true });
    }
  }
  if (real.length > 1) {
    const n = names.filter(({ lead }) => !lead).every((name) => name.n !== null) ? own : null;
    names.push({ text: real.join(' '), show: '', n, full: true });
  }
  const suffix = number && number !== '1' ? ` (Book ${number})` : '';
  const canon = real.join(' : ') + suffix;
  return { names, series, number, canon };
}

export function reviewSearchAuthors(credit: string): string[] {
  const penNames = credit.split(PEN_NAMES);
  const [written, ...aliases] = penNames.map((part) => part.trim()).filter(Boolean);
  if (!written) return [];
  if (aliases.length) return [written, ...aliases];
  const tokens = firstAuthorTokens(written);
  const surname = authorSurname(written);
  if (tokens.slice(0, -1).some((token) => token.length === 1)) return [written, surname];
  return [penNames.length === 1 && tokens[0]?.length > 1 ? surname : written];
}

function searchText(book: ReviewBook, names: Name[]): string {
  const usable = names.filter(({ full, lead }) => !full && !lead);
  if (!usable.length) return '';
  const numbered = usable.find(({ n }) => n !== null && n !== '1');
  const marker = /\bvol/i.test(book.title) ? 'volume' : 'book';
  const first = names.find(({ lead }) => lead) ?? usable[0];
  const second = usable[1];
  const titles = numbered
    ? [numbered.how === 'attached' ? numbered.written! : `${numbered.show} ${numbered.n}`, `${numbered.show} ${marker} ${numbered.n}`]
    : [first.show, ...(second && second.text.split(' ').length <= 5 ? [second.show] : [])];
  return [
    quotedAlternatives(titles),
    quotedAlternatives(reviewSearchAuthors(book.author)),
    '(review OR thoughts OR opinion OR finished OR "worth reading")',
  ]
    .filter(Boolean)
    .join(' ');
}

function quotedAlternatives(values: string[]): string {
  const phrases = values.map((text) => text.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const quoted = phrases.map((text) => `"${text}"`);
  return quoted.length > 1 ? `(${quoted.join(' OR ')})` : (quoted[0] ?? '');
}

function credits(credit: string): Credit[] {
  return credit.split(/\s+aka\s+|\s*[,&]\s*|\s+and\s+/i).flatMap((name) => {
    const tokens = normalize(name.replace(/\b(?:professor|prof|dr|sir|jr|sr|phd)\b\.?/gi, '')).split(' ');
    const last = tokens.at(-1);
    return last ? [{ full: tokens.join(' '), last, given: tokens.slice(0, -1) }] : [];
  });
}

interface ScanWord {
  text: string;
  written: string;
  before: string;
  after: string;
}

function scanWords(raw: string): ScanWord[] {
  const folded = fold(raw);
  const matches = [...folded.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  let end = 0;
  return matches.map(({ 0: written, index }, at) => {
    const before = folded.slice(end, index);
    end = index + written.length;
    return { text: written.toLowerCase(), written, before, after: folded.slice(end, matches[at + 1]?.index) };
  });
}

function isRatingOrQuantity(words: ScanWord[], end: number): boolean {
  if (/^\s*%/.test(words[end - 1].after)) return true;
  const [next, second, third] = words.slice(end, end + 3).map(({ text, before }) => (SENTENCE_END.test(before) ? '' : text));
  const quantity = (word: string | undefined) => !!word && (UNIT.test(word) || /^thumbs?$/.test(word));
  if (quantity(next) || (next === 'out' && second === 'of' && /^\d+$/.test(third ?? ''))) return true;
  const joined = /^(?:and|or|to)$/.test(next ?? '');
  const range = /^\s*[-\u2013\u2014]\s*$/.test(words[end]?.before ?? '');
  const other = joined ? second : next;
  return (joined || range) && !!other && (/^\d+$/.test(other) || MARKED_NUMBERS.includes(other)) && quantity(joined ? third : second);
}

function volumeAt(words: ScanWord[], index: number, allowed: string | null, marker: string, comment: boolean) {
  const word = words[index];
  if (!word) return null;
  const { text, written, before } = word;
  if (comment && marker) {
    const separator = /^(?:vol|bk|no)$/.test(marker) ? before.replace(/^\./, '') : before;
    if (SENTENCE_END.test(separator)) return null;
  }
  const hashed = /#\s*$/.test(before);
  const marked = !!marker || hashed;
  const digits = /^\d{1,4}$/.test(text);
  const roman = ROMAN.test(text) && written === text.toUpperCase();
  const firstOrUnknown = allowed === null || allowed === '1';
  if (!(digits || roman || ((marked || firstOrUnknown) && MARKED_NUMBERS.includes(text)))) return null;

  const following = words[index + 1];
  const decimal = digits && following?.before === '.' && /^\d+$/.test(following.text);
  if (decimal && !comment && !firstOrUnknown && !allowed?.includes('.')) return null;
  const rangeEnd = following?.text === 'to' ? index + 2 : index + 1;
  const rangeSeparator = following?.text === 'to' || /^\s*[-\u2013\u2014]\s*$/.test(following?.before ?? '');
  const range =
    firstOrUnknown &&
    digits &&
    rangeSeparator &&
    /^\d{1,4}$/.test(words[rangeEnd]?.text ?? '') &&
    (!comment || !SENTENCE_END.test((following?.before ?? '') + (words[rangeEnd]?.before ?? '')));
  const end = range ? rangeEnd + 1 : index + (decimal ? 2 : 1);
  const next = comment && SENTENCE_END.test(words[end]?.before ?? '') ? '' : (words[end]?.text ?? '');
  if (digits && /^\s*\/\s*$/.test(words[end]?.before ?? '') && /^\d+$/.test(next)) return null;
  if ((comment ? isRatingOrQuantity(words, end) : UNIT.test(next)) || (marked && /^(?:of|in)$/.test(next)) || (comment && next === 'of')) return null;
  const n = range ? `${readNumber(text)}-${readNumber(words[rangeEnd].text)}` : decimal ? `${text}.${following.text}` : readNumber(text);
  if ((hashed || marker === 'number') && n === '1' && RANKED_NOUN.test(next)) return null;
  const year = !decimal && /^\d{4}$/.test(text) && Number(text) >= 1000 && Number(text) <= 2999;
  if (year && (comment || (!range && !marked && n !== allowed))) return null;
  return { n, marked, end, compound: range || decimal };
}

function volumesAt(words: ScanWord[], index: number, allowed: string | null, marker: string, comment: boolean) {
  const volume = volumeAt(words, index, allowed, marker, comment);
  if (!volume) return [];
  const volumes = [volume];
  if (!comment || !/^(?:books|volumes)$/.test(marker)) return volumes;

  for (let next = volume.end; words[next];) {
    const separator = words[next];
    if (SENTENCE_END.test(separator.before)) break;
    const joined = /^(?:and|or)$/.test(separator.text);
    if (!joined && !/[,&]/.test(separator.before)) break;
    const listed = volumeAt(words, next + Number(joined), allowed, marker, comment);
    if (!listed) break;
    volumes.push(listed);
    next = listed.end;
  }
  return volumes;
}

function tiedNumbers(words: ScanWord[], at: number, allowed: string | null, comment: boolean, fallbackMarker = '') {
  if (comment && SENTENCE_END.test(words[at]?.before ?? '')) return [];
  const next = words[at]?.text ?? '';
  const marker = VOLUME_MARKER.test(next) || next === 'no' ? next : '';
  return volumesAt(words, at + Number(!!marker), allowed, marker || fallbackMarker, comment);
}

function markedVolumes(words: ScanWord[], allowed: string | null, comment: boolean) {
  return words.flatMap(({ text, before }, index) => {
    const marker = VOLUME_MARKER.test(text) ? text : '';
    if (!marker && !/#\s*$/.test(before)) return [];
    return volumesAt(words, index + Number(!!marker), allowed, marker, comment).map(({ n }) => ({ n, at: index }));
  });
}

function nameEnds(tokens: string[], name: string): number[] {
  const phrase = name.split(' ');
  const ends: number[] = [];
  for (let index = 0; index + phrase.length <= tokens.length; index++) {
    if (phrase.every((word, offset) => tokens[index + offset] === word)) ends.push(index + phrase.length);
  }
  return ends;
}

function* bookNameMatches(tokens: string[], names: Name[]) {
  for (const name of names) {
    const size = name.text.split(' ').length;
    // A lead may match an abbreviation, but cannot bypass the number on the longer name.
    const longer = name.lead ? names.filter((other) => !other.full && other.text.startsWith(name.text + ' ')) : [];
    const longerStarts = new Set(longer.flatMap(({ text }) => nameEnds(tokens, text).map((end) => end - text.split(' ').length)));
    for (const end of nameEnds(tokens, name.text)) {
      if (!longerStarts.has(end - size)) yield { name, end, size };
    }
  }
}

function unnumberedMentionMatches(name: Name, marked: string[]): boolean {
  return name.n === null || (marked.every((n) => n === name.n || n === name.decimal) && (name.n === '1' || marked.includes(name.n)));
}

function preserveTitlePunctuation(words: ScanWord[], tokens: string[], names: Name[]): void {
  if (!names.some(({ show }) => /[!?]/.test(show))) return;
  const changed = new Set<number>();
  for (const { name, end, size } of bookNameMatches(tokens, names)) {
    if (!/[!?]/.test(name.show)) continue;
    for (const [offset, word] of scanWords(name.show).entries()) {
      const punctuation = /^[!?]+/.exec(word.after.trimStart())?.[0];
      if (!punctuation) continue;
      const at = end - size + offset;
      const matched = words[at];
      if (!matched || changed.has(at)) continue;
      const after = matched.after.trimStart();
      if (!after.startsWith(punctuation)) continue;
      changed.add(at);
      matched.after = after.slice(punctuation.length);
      if (words[at + 1]) words[at + 1].before = matched.after;
    }
  }
}

function commentSentences(words: ScanWord[]): number[] {
  let sentence = 0;
  return words.map(({ before, text }, index) => {
    const previous = words[index - 1]?.text ?? '';
    const decimal = before === '.' && /^\d+$/.test(previous) && /^\d+$/.test(text);
    const abbreviatedMarker =
      before.startsWith('.') && /^(?:vol|bk|no)$/.test(previous) && (/^\d{1,4}$/.test(text) || ROMAN.test(text) || MARKED_NUMBERS.includes(text));
    if (!decimal && SENTENCE_END.test(abbreviatedMarker ? before.slice(1) : before)) sentence++;
    return sentence;
  });
}

function commentMatches(identity: BookIdentity, body: string, own: string | null): boolean {
  const words = scanWords(body);
  const tokens = words.map(({ text }) => text);
  preserveTitlePunctuation(words, tokens, identity.names);
  const marked = markedVolumes(words, own, true);
  const numbers = marked.map(({ n }) => n);
  const conflicts: number[] = [];
  let namesBook = false;
  for (const { name, end, size } of bookNameMatches(tokens, identity.names)) {
    const tied = tiedNumbers(words, end, own, true);
    if (tied.some(({ n }) => n === (name.n ?? own))) return true;
    if (tied.some(({ n }) => n !== name.decimal)) conflicts.push(end - size);
    else if (unnumberedMentionMatches(name, numbers)) namesBook = true;
  }

  if (identity.series?.name) {
    const series = identity.series;
    const size = series.name.split(' ').length;
    for (const end of nameEnds(tokens, series.name)) {
      const tied = tiedNumbers(words, end, own, true);
      if (tied.some(({ n }) => n === (series.n ?? own) || n === series.decimal)) return true;
      if (tied.length && !(own === null && namesBook)) conflicts.push(end - size);
    }
  }

  // A standalone marker can refer to a different book and cannot override a tied conflict.
  if (!namesBook && !marked.some(({ n }) => n === own)) conflicts.push(...marked.map(({ at }) => at));

  const references: number[] = [];
  for (const [index, word] of words.entries()) {
    const next = words[index + 1];
    if (word.text !== 'this' || !next || !/^(?:book|one|novel)$/.test(next.text) || SENTENCE_END.test(next.before)) continue;
    const tied = tiedNumbers(words, index + 2, own, true, next.text);
    if (!tied.length) references.push(index);
    else if (tied.some(({ n }) => n !== own)) conflicts.push(index);
  }
  if (!conflicts.length) return true;
  if (!references.length) return false;

  const sentences = commentSentences(words);
  const bookSentences = new Set(references.map((at) => sentences[at]));
  return conflicts.every((at) => bookSentences.has(sentences[at]) || bookSentences.has(sentences[at] - 1));
}

function withoutNames(raw: string, names: Name[], replacement = ' '): string {
  let rest = fold(raw);
  for (const { text } of [...names].sort((a, b) => b.text.length - a.text.length)) {
    const name = text.split(' ').join('[^\\p{L}\\p{M}\\p{N}]+');
    rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:(?:a|an|the)\\s+)?${name}(?![\\p{L}\\p{M}\\p{N}])`, 'giu'), replacement);
  }
  return rest;
}

function withoutCredits(title: string, authors: Credit[]): string {
  let rest = normalize(title);
  for (const { full, given, last } of authors) {
    const initials = given.map((part) => part[0]);
    const names = [full, `${initials.join(' ')} ${last}`.trim(), `${initials.join('')} ${last}`.trim(), last].join('|');
    rest = rest.replace(new RegExp(`(?:^| )(?:(?:by )?(?:${names})s?)(?= |$)`, 'g'), ' ');
  }
  return rest.trim();
}

function wrongCredit(raw: string, names: Name[], authors: Credit[]): boolean {
  const rest = withoutNames(raw, names).replace(/\b(?:narrated|read)\s+by\b/gi, ' ');
  const by = /\bby\s+((?:(?:[\p{Lu}][\p{L}.'’-]*\.?|de|van|von|der|la|le|du|di|da|bin|al)\s*){1,5})/u.exec(rest);
  if (!by) return false;
  const said = normalize(by[1]).split(' ');
  return !authors.some(({ full, last }) => said.includes(last) || said.join('').includes(full.replace(/ /g, '')));
}

function scanTitle(identity: BookIdentity, written: string, authors: Credit[], seriesIsDistinct: boolean, seriesAlias: string | undefined) {
  const refused = { readable: false, strong: false, namesBook: false };
  if (REQUEST.test(written)) return refused;
  const allowed = identity.number ?? '1';
  const words = scanWords(written);
  const tokens = words.map(({ text }) => text);
  const tiedAt = (at: number) => tiedNumbers(words, at, allowed, false);
  const numbers = markedVolumes(words, allowed, false).map(({ n }) => n);
  let clean = false;
  let strong = false;
  let namesBook = false;
  let conflict = false;
  let tiedOwn = false;
  for (const { name, end, size } of bookNameMatches(tokens, identity.names)) {
    if (SERIES_WORD.test(tokens[end] ?? '')) continue;
    const volumes = tiedAt(end).filter(({ n }) => n !== name.decimal);
    const bookName = !name.lead && (!seriesAlias || seriesNameToken(name.text) !== seriesAlias);
    if (!volumes.length && unnumberedMentionMatches(name, numbers)) {
      clean = true;
      strong ||= !name.lead && size >= 3;
      namesBook ||= bookName;
    }
    for (const tied of volumes) {
      if (tied.n === (name.n ?? allowed)) {
        tiedOwn = true;
        clean = true;
        strong ||= !name.lead && size + 1 >= 3;
        namesBook ||= bookName;
      } else if (!(tied.marked && !tied.compound && identity.number === null && seriesIsDistinct)) conflict = true;
    }
  }
  const series = identity.series;
  if (series?.name && (series.n || series.decimal)) {
    for (const end of nameEnds(tokens, series.name)) {
      for (const tied of tiedAt(end)) {
        if (tied.n === series.decimal) continue;
        if (tied.n === series.n) tiedOwn = true;
        else conflict = true;
      }
    }
  }
  if (!clean || (conflict && !tiedOwn) || wrongCredit(written, identity.names, authors)) return refused;
  return { readable: true, strong, namesBook };
}

function authorEvidence(text: string, authors: Credit[]): number {
  const normal = normalize(text);
  const folded = text.normalize('NFKD').replace(/\p{Mn}+/gu, '');
  let weak = false;
  for (const { full, last, given } of authors) {
    const has = (pattern: string) => new RegExp(`(?:^| )${pattern}(?: |$)`).test(normal);
    if (containsWord(normal, full)) return 3;
    if (!given.length) continue;
    const initials = given.map((word) => word[0]);
    if (has(`${initials.join(' ')} ${last}`) || has(`${initials.join('')} ${last}`) || has(`${given[0]} ${last}`) || has(`${given[0]} \\S+ ${last}`))
      return 3;
    const cap = last[0].toUpperCase() + last.slice(1);
    if (new RegExp(`\\bby\\s+${cap}\\b|\\b${cap}['’]s\\b|\\b${cap}s['’]`, 'u').test(folded)) return 3;
    weak ||= new RegExp(`[^.!?\\n]\\s${cap}\\b`).test(text);
  }
  return weak ? 1 : 0;
}

function seriesEvidence(text: string, names: Name[], series: string | undefined): boolean {
  if (!series || names.some((name) => name.text.includes(series) || series.includes(name.text))) return false;
  const tokens = series.split(' ');
  const capitalized = tokens
    .map((word) => {
      const cap = word[0].toUpperCase() + word.slice(1);
      return STOP.has(word) ? `(?:${word}|${cap})` : cap;
    })
    .join("[\\s'’:,-]+");
  const plain = text
    .normalize('NFKD')
    .replace(/\p{Mn}+/gu, '')
    .replace(/['’]/g, '');
  if (tokens.length >= 2) return new RegExp(`\\b${capitalized}\\b`).test(plain);
  return new RegExp(
    `\\b${capitalized}\\s+(?:series|saga|trilogy|cycle|books?|novels?|universe|#?\\d)|\\b(?:the|in)\\s+${capitalized}\\b.*\\b(?:series|books|novels)\\b`,
  ).test(plain);
}
