import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { validateJson } from '../../ai/ai-json';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { AiUnitSkipped, type AiRunContext, type AiStep, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { parseJsonReply } from '../../story-guides/pipeline/json-reply';
import { nameKey, splitWords } from '../../story-guides/pipeline/name-text';
import { laterNames, linesUnits, namedLater } from '../../story-guides/pipeline/lines-step';
import { mergeResult, namesResults } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { TextStepResult } from '../../story-guides/pipeline/text-step';
import { narrationIndex, type PlusNarratorReview } from './narrator-ledger';
import { plusTextResult } from './plus-mode';
import { markStrandsFailure } from './strands-gate';

export const TIME_LABEL_WORDS = 4;

export function timeLabel(text: unknown): string {
  return typeof text === 'string'
    ? splitWords(text)
        .slice(0, TIME_LABEL_WORDS)
        .join(' ')
        .replace(/[,;:]$/u, '')
    : '';
}

const SETTING_RULE = `Always add setting: the city, town or region where most of this chapter's action takes place, written as
the chapter names it, at most ${TIME_LABEL_WORDS} words. Prefer a name from the places named in this chapter. A place that is only remembered, talked about or travelled
toward is not the setting. Leave setting out if the lines do not show where the chapter is set.`;

const SYSTEM = `You place one chapter of a novel on the story's timeline.

A strand is a stretch of story time. Chapters that follow different people or places in the same
period share a strand. A chapter starts a new strand only when it is set years apart from every
strand so far: for example the same people as children, or long afterwards.

You get the section titles read so far with the strand each was given, a note on each strand, the
names in this chapter that were seen before and in which strand, and the opening and closing lines
of the chapter.

Judge by what the text shows: the age and stage of life of people named in the notes, who is alive,
what they already know, own or have become, where they live, stated dates or spans of time, and
whether sections titled alike have shared a strand so far. A memory, dream or tale told inside a
scene does not move the chapter. Place the scene in which it is told.

Answer with JSON only.
- An existing strand: {"strand":"A","setting":"..."}
- A new strand: {"strand":"new","gap":"years_before" or "years_after","than":"A","note":"...","label":"...","setting":"..."}
  than is the nearest existing strand. gap says when this chapter is set compared with than:
  years_before or years_after. If it is set in the same period as than, gap is same_period and the
  chapter joins than: a new point of view, place or group of people in the same period is not a new
  strand. note has at most 30 words: who the strand follows, their age or stage of life, and where. No plot.
- If the lines do not show it: {"strand":"unclear","setting":"..."}

A label has at most ${TIME_LABEL_WORDS} words and names this time so that it can stand as a heading over facts from
it: choose a stage of life, place or stated span of time. Keep only what distinguishes this strand. No verb, no plot.

${SETTING_RULE}

Use only what is given here. Never use knowledge of the book, series or adaptations. Write the note
and label in the language of the chapter.`;

const FIRST_SYSTEM = `Write a note of at most 30 words on who this chapter follows, their age or stage of life, and where. No plot.
A label has at most ${TIME_LABEL_WORDS} words and names this time so that it can stand as a heading over facts from
it: choose a stage of life, place or stated span of time. Keep only what distinguishes this strand. No verb, no plot.
Use only the excerpt. Never use knowledge of the book, series or adaptations. Write in the language of the chapter.
${SETTING_RULE}
Answer with JSON only as {"note":"...","label":"...","setting":"..."}.`;

const logger = new Logger('StoryGuidePlus');
const STRAND_IDS = ['A', 'B', 'C', 'D', 'E', 'F'];
const LEGACY_GAPS: Record<string, string> = { before: 'years_before', after: 'years_after' };

interface ChapterEvidence {
  number: number;
  title: string | null;
  words: number;
  names: Map<string, string>;
  places: string[];
  excerpt: string;
}

interface Strand {
  id: string;
  note: string;
  label?: string;
  labelChapter?: number;
  words: number;
}

export interface ChapterStrand {
  strand: string;
  main: string;
  earlier: readonly string[];
  rebase: boolean;
  labels?: Record<string, string>;
  setting?: string;
}

export interface StrandState {
  strands: Strand[];
  chapters: Map<number, ChapterStrand>;
  sightings: Map<string, Set<string>>;
  words: number;
  main?: Strand;
}

function emptyState(): StrandState {
  return { strands: [], chapters: new Map(), sightings: new Map(), words: 0 };
}

function chapterEvidence(text: TextStepResult, names: ReturnType<typeof namesResults>): ChapterEvidence[] {
  const byChapter = new Map<number, Map<string, string>>();
  const placesByChapter = new Map<number, Map<string, string>>();
  for (const { chapter, entries } of names.values()) {
    let local = byChapter.get(chapter);
    if (!local) byChapter.set(chapter, (local = new Map()));
    for (const { name, aliases, kind } of entries) {
      if (kind === 'place') {
        let places = placesByChapter.get(chapter);
        if (!places) placesByChapter.set(chapter, (places = new Map()));
        if (!places.has(nameKey(name))) places.set(nameKey(name), name);
      }
      if (kind !== 'character') continue;
      for (const spelling of [name, ...aliases]) local.set(nameKey(spelling), spelling);
    }
  }
  const prose = new Map<number, string[]>();
  for (const passage of text.passages) {
    let paragraphs = prose.get(passage.chapter);
    if (!paragraphs) prose.set(passage.chapter, (paragraphs = []));
    paragraphs.push(passage.text);
  }
  return text.chapters.map(({ number, title }) => {
    const text = prose.get(number)?.join('\n') ?? '';
    const words = [...text.matchAll(/\S+/gu)];
    const opening = text.slice(0, words[350]?.index).trim();
    const closing = text.slice(words.at(-120)?.index ?? 0).trim();
    return {
      number,
      title,
      words: words.length,
      names: byChapter.get(number) ?? new Map(),
      places: [...(placesByChapter.get(number)?.values() ?? [])].slice(0, 30),
      excerpt: `<opening>\n${opening}\n</opening>\n<closing>\n${closing}\n</closing>`,
    };
  });
}

function placesLine(chapter: ChapterEvidence) {
  return `Places named in this chapter: ${chapter.places.join(', ') || 'none'}`;
}

function affinity(state: StrandState, chapter: ChapterEvidence) {
  const only = new Map<string, string[]>();
  const shared = new Map<string, string[]>();
  for (const [key, name] of chapter.names) {
    const sightings = state.sightings.get(key);
    if (sightings?.size === 1) {
      const id = [...sightings][0];
      const list = only.get(id) ?? [];
      list.push(name);
      only.set(id, list);
    } else if (sightings && sightings.size > 1) {
      const group = [...sightings].sort().join(' and ');
      const list = shared.get(group) ?? [];
      list.push(name);
      shared.set(group, list);
    }
  }
  return { only, shared };
}

function placeChapter(state: StrandState, chapter: ChapterEvidence, answer?: Record<string, unknown>) {
  const { strands, main } = state;
  const note = typeof answer?.note === 'string' ? splitWords(answer.note).slice(0, 30).join(' ') : '';
  let strand = strands.find(({ id }) => answer?.strand === id);
  const gap = answer?.gap ?? LEGACY_GAPS[String(answer?.when)];
  const neighbor = strands.findIndex(({ id }) => answer?.than === id);
  if (answer?.strand === 'new' && gap === 'same_period' && neighbor >= 0) strand = strands[neighbor];
  else if (!main || (answer?.strand === 'new' && note && strands.length < STRAND_IDS.length)) {
    if (!main || (neighbor >= 0 && (gap === 'years_before' || gap === 'years_after'))) {
      strand = { id: STRAND_IDS[strands.length], note, words: 0 };
      const label = timeLabel(answer?.label);
      if (label) {
        strand.label = label;
        strand.labelChapter = chapter.number;
      }
      strands.splice(main ? neighbor + Number(gap === 'years_after') : 0, 0, strand);
    }
  }
  if (!strand) {
    const ranked = [...affinity(state, chapter).only].sort((a, b) => b[1].length - a[1].length);
    const [best, next] = ranked;
    const winner = best && best[1].length >= 3 && best[1].length > (next?.[1].length ?? 0) ? best[0] : undefined;
    strand = strands.find(({ id }) => id === winner) ?? main!;
  }
  for (const key of chapter.names.keys()) {
    let sightings = state.sightings.get(key);
    if (!sightings) state.sightings.set(key, (sightings = new Set()));
    sightings.add(strand.id);
  }
  strand.words += chapter.words;
  state.words += chapter.words;
  state.main = strands.findLast(({ words }) => words * 4 >= state.words) ?? strands.reduce((a, b) => (a.words > b.words ? a : b));
  const labels = Object.fromEntries(strands.flatMap(({ id, label }) => (label ? [[id, label]] : [])));
  const setting = timeLabel(answer?.setting);
  state.chapters.set(chapter.number, {
    strand: strand.id,
    ...(setting && { setting }),
    ...(Object.keys(labels).length && { labels }),
    main: state.main.id,
    earlier: strands.slice(0, strands.indexOf(state.main)).map(({ id }) => id),
    rebase: Boolean(main && main !== state.main),
  });
}

function replay(chapters: readonly ChapterEvidence[], answers: ReadonlyMap<string, unknown>) {
  const state = emptyState();
  for (const chapter of chapters) placeChapter(state, chapter, answers.get(`c${chapter.number}`) as Record<string, unknown> | undefined);
  return state;
}

type Context = AiRunContext<StoryGuideSubject>;

function evidenceCache() {
  const cache = new WeakMap<TextStepResult, ChapterEvidence[]>();
  return (ctx: Context) => {
    const text = plusTextResult(ctx);
    let chapters = cache.get(text);
    if (!chapters) cache.set(text, (chapters = chapterEvidence(text, namesResults(ctx))));
    return chapters;
  };
}

export function strandTimeline() {
  const evidence = evidenceCache();
  const cache = new WeakMap<ReadonlyMap<string, unknown>, { done: number; skipped: number; timeline: StrandState }>();
  return (ctx: Context) => {
    const answers = ctx.results('strands');
    const skipped = ctx.skipped('strands');
    if (answers.size === 0 && skipped.size === 0) return undefined;
    let saved = cache.get(answers);
    if (saved?.done !== answers.size || saved.skipped !== skipped.size) {
      const checked = new Map(answers);
      const text = plusTextResult(ctx);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const review = ctx.results('review').get('cast') as PlusNarratorReview | undefined;
      const narration = review?.narration && narrationIndex(text, mergeResult(ctx), review);
      const firstUnit = new Map<number, number>();
      for (const { index, through } of linesUnits(text).units) {
        if (!firstUnit.has(through.chapter)) firstUnit.set(through.chapter, index);
      }
      for (const [id, raw] of answers) {
        const answer = raw as Record<string, unknown>;
        if (typeof answer?.label !== 'string') continue;
        const label = timeLabel(answer.label);
        const unit = firstUnit.get(Number(id.slice(1)));
        const unsafe =
          unit === undefined || namedLater(label, narration?.names(unit, lexicon) ?? laterNames(unit, text, mergeResult(ctx), lexicon)).length > 0;
        checked.set(id, { ...answer, label: unsafe ? undefined : label });
      }
      saved = { done: answers.size, skipped: skipped.size, timeline: replay(evidence(ctx), checked) };
      cache.set(answers, saved);
    }
    return saved.timeline;
  };
}

export function strandsStep(): AiStep<StoryGuideSubject> {
  const evidence = evidenceCache();
  const prefixes = new WeakMap<AbortSignal, { next: number; state: StrandState }>();
  const narrations = new WeakMap<PlusNarratorReview, ReturnType<typeof narrationIndex>>();
  function request(ctx: Context, id: string): AiStepRequest & { schema: NonNullable<AiStepRequest['schema']> } {
    const chapters = evidence(ctx);
    const at = chapters.findIndex(({ number }) => id === `c${number}`);
    const chapter = chapters[at];
    const review = ctx.results('review').get('cast') as PlusNarratorReview | undefined;
    let narration = review?.narration && narrations.get(review);
    if (review?.narration && !narration) {
      narration = narrationIndex(plusTextResult(ctx), mergeResult(ctx), review);
      narrations.set(review, narration);
    }
    const narrationLine = narration?.chapter(chapter.number);
    const excerpt = narrationLine ? `${narrationLine}\n\n${chapter.excerpt}` : chapter.excerpt;
    const options = { effort: 'minimal', maxOutputTokens: 200 } as const;
    const string = { type: 'string' };
    const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    });
    if (at === 0)
      return {
        ...options,
        system: FIRST_SYSTEM,
        user: `${placesLine(chapter)}\n\n${excerpt}`,
        schema: object({ note: string, label: string, setting: string }, ['note', 'label']),
      };
    let prefix = prefixes.get(ctx.signal);
    if (!prefix || prefix.next > at) {
      prefix = { next: 0, state: emptyState() };
      prefixes.set(ctx.signal, prefix);
    }
    const answers = ctx.results('strands');
    const { state } = prefix;
    while (prefix.next < at) {
      const previous = chapters[prefix.next++];
      placeChapter(state, previous, answers.get(`c${previous.number}`) as Record<string, unknown> | undefined);
    }
    const ids = state.strands.map(({ id }) => id);
    const { only, shared } = affinity(state, chapter);
    const sections = chapters
      .slice(Math.max(0, at - 11), at + 1)
      .map(({ number, title }) => `${number}. ${title ?? ''} -> ${state.chapters.get(number)?.strand ?? '?'}`);
    const notes = state.strands.map(({ id, note }) => `${id}: ${note}`);
    const affinityLine = [
      ...ids.map((id) => `only in ${id}: ${only.get(id)?.join(', ') || 'none'}`),
      ...[...shared].map(([group, names]) => `in ${ids.length === 2 ? 'both' : group}: ${names.join(', ')}`),
    ];
    return {
      ...options,
      system: SYSTEM,
      user: `Sections so far:\n${sections.join('\n')}\n\nStrands, in story order:\n${notes.join('\n')}\n\nNames in this chapter seen before: ${affinityLine.join('; ')}\n\n${placesLine(chapter)}\n\n${excerpt}`,
      schema: object(
        {
          strand: { ...string, enum: [...ids, 'new', 'unclear'] },
          gap: { ...string, enum: ['same_period', 'years_before', 'years_after'] },
          than: { ...string, enum: ids },
          note: string,
          label: string,
          setting: string,
        },
        ['strand'],
      ),
    };
  }
  return {
    id: 'strands',
    version: 7,
    slot: 'fast',
    dependsOn: ['text', 'names', 'merge'],
    sequential: true,
    optional: true,
    units: (ctx) => (plusTextResult(ctx).mode === 'nonfiction' ? [] : evidence(ctx).map(({ number }) => ({ id: `c${number}` }))),
    fingerprint: (ctx, { id }) => hashOf(request(ctx, id)),
    async run(ctx, { id }) {
      const start = Date.now();
      const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId} unit=${id}`;
      logger.log(`[story_guide.plus_strands] [start] ${ids} - placing chapter`);
      try {
        const input = request(ctx, id);
        const reply = await ctx.complete(input);
        const parsed = parseJsonReply(reply.text);
        const answer = parsed && !validateJson(parsed, input.schema) ? parsed : null;
        logger.log(`[story_guide.plus_strands] [end] ${ids} durationMs=${Date.now() - start} parsed=${Boolean(answer)} - chapter placement received`);
        if (!answer) return { strand: 'unclear' };
        return typeof answer.label === 'string' ? { ...answer, label: timeLabel(answer.label) } : answer;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(
          `[story_guide.plus_strands] [fail] ${ids} durationMs=${Date.now() - start} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="${sanitizeLogValue(message)}" - chapter placement failed`,
        );
        if (error instanceof AiUnitSkipped) return { strand: 'unclear' };
        markStrandsFailure(ctx.signal, error);
        throw error;
      }
    },
  };
}
