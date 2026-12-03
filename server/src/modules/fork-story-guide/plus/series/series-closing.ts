import { Logger } from '@nestjs/common';
import { gzipSync } from 'node:zlib';
import type { ForkStoryGuideEventReference } from '@bookorbit/types';
import type { AiStep } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { StoryAnchors } from '../../../story-guides/pipeline/anchors';
import { mergeResult, reviewResult, textResult } from '../../../story-guides/pipeline/step-context';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../../story-guides/pipeline/text-step';
import { composeFictionCards } from '../card/assemble-cards';
import type { CardState, CardUnitResult } from '../card/card-state';
import { strandTimeline } from '../strands';
import { seriesIdentity } from './series-identity';
import { seriesOrigin, seriesSeen } from './series-marks';
import { seedReplay } from './series-replay';
import type { ClosingState, MainVolume, SeriesEvent } from './series-state';
import { MAX_CLOSING_BYTES, type StoredClosing } from './series-state.repository';

const logger = new Logger('StoryGuidePlus');

function encodeClosing(closing: ClosingState) {
  const json = Buffer.from(JSON.stringify(closing));
  if (json.length <= MAX_CLOSING_BYTES) return { json, reduced: 0 };
  const candidates = closing.ledger.filter(({ tier, key }) => tier === 'brief' && Object.hasOwn(closing.cards, key)).sort((a, b) => a.last - b.last);
  let estimated = json.length;
  let reduced = 0;
  for (const { key } of candidates) {
    const card = closing.cards[key];
    const line: CardState = {
      ...card,
      tier: 'line',
      texts: card.texts.line ? { line: card.texts.line } : {},
      lists: card.lists.deathHistory ? { deathHistory: card.lists.deathHistory } : {},
    };
    estimated -= Buffer.byteLength(JSON.stringify(card)) - Buffer.byteLength(JSON.stringify(line));
    closing.cards[key] = line;
    reduced++;
    if (estimated <= MAX_CLOSING_BYTES) break;
  }
  return { json: Buffer.from(JSON.stringify(closing)), reduced };
}

export function seriesClosingStep(source: StoryTextSource, world: boolean, focus: readonly string[]): AiStep<StoryGuideSubject> {
  const strands = strandTimeline();
  return {
    id: 'closing',
    version: 5,
    slot: null,
    dependsOn: ['text', 'merge', 'review', 'identity', 'series', 'strands', 'profiles', ...(world ? ['cards'] : [])],
    units: (ctx) => (seriesIdentity(ctx) && ctx.subject.volume?.role === 'main' ? [{ id: 'book' }] : []),
    fingerprint: (ctx) => hashOf(ctx.subject.volume, ctx.subject.seed, ctx.subject.text.language, focus),
    async run(ctx): Promise<StoredClosing | null> {
      const started = Date.now();
      const volume = ctx.subject.volume as MainVolume;
      const identity = seriesIdentity(ctx)!;
      const seed = ctx.subject.seed;
      const text = textResult(ctx);
      const merge = mergeResult(ctx);
      const review = reviewResult(ctx);
      const mapped = seedReplay(
        seed,
        identity,
        review.cast.map(({ id }) => id),
      );
      const { book: sourceBook } = await source.read(ctx.subject.file);
      const anchors = new StoryAnchors(text, new Map(sourceBook.sections.map(({ index, text }) => [index, text])));
      const results = [...ctx.results('profiles').values(), ...(world ? ctx.results('cards').values() : [])] as CardUnitResult[];
      const book = composeFictionCards(text, merge, review, results, world, ctx.subject.text.language, strands(ctx), focus, {
        ...mapped,
        position: volume.position,
      });
      const chapters = new Map(text.chapters.map((chapter) => [chapter.number, chapter]));
      const origins = book.index.units.map(({ through }) => {
        const chapter = chapters.get(through.chapter)!;
        return seriesOrigin(volume.position, chapter, anchors.through(through) ?? { s: chapter.s, end: true });
      });
      const at = (unit: number) => origins[unit];
      const ref = (value: ForkStoryGuideEventReference | undefined) => {
        if (!value || value.book !== undefined) return value;
        const origin = eventOrigins.get(value.id);
        return { ...value, book: volume.position, ...(origin && { origin }) };
      };
      const eventOrigins = new Map(book.events.filter(({ n }) => n > 0).map((event) => [event.n, at(event.unit)]));
      const cards = new Map(Object.entries(seed?.cards ?? {}));
      const carried = new Set(identity.ledger.map(({ key }) => key));
      const fallback = new Map<number, { unit: number; text: string }>();
      for (const [unit, item] of book.index.units.entries()) {
        for (const { entity, text } of book.lines.get(item.id)?.lines ?? []) if (text) fallback.set(entity, { unit, text });
      }
      const ledger = identity.ledger.map((entry) => ({ ...entry }));
      const entries = new Map(ledger.map((entry) => [entry.key, entry]));
      for (const { id } of review.cast) {
        const key = identity.keys[id];
        const state = book.cards.get(id);
        const line = fallback.get(id);
        if (!state && !line) continue;
        const entry = entries.get(key)!;
        const tier = state?.tier ?? 'line';
        const texts: CardState['texts'] = {};
        for (const field of ['line', 'intro', 'role']) {
          const item = state?.texts[field];
          if (item) texts[field] = { text: item.text, from: -1, origin: item.origin ?? at(item.from) };
        }
        if (!texts.line && line) texts.line = { text: line.text, from: -1, origin: at(line.unit) };
        const lists: CardState['lists'] = Object.fromEntries(
          Object.entries(state?.lists ?? {}).map(([field, facts]) => [
            field,
            facts.flatMap((fact) => {
              if (fact.until !== undefined) return [];
              const { strand } = fact;
              const origin = fact.origin ?? at(fact.from);
              const seen = seriesSeen(fact, origin, at);
              const mark = seen && {
                first: seen.first,
                count: seen.count + (fact.seen?.count ?? 0),
                latest: [...seen.latest, ...(seen.current ?? [])].slice(-2),
              };
              const eraLabel =
                fact.eraLabel ??
                (strand && fact.era === 'earlier' ? (state?.stages?.[strand]?.text ?? book.timeline?.at(-1)?.labels?.[strand]) : undefined);
              return [
                {
                  text: fact.text,
                  era: fact.era,
                  from: -1,
                  origin,
                  cause: ref(fact.cause),
                  ...(eraLabel && { eraLabel }),
                  ...(mark && { seen: { count: 0, units: [], previous: mark } }),
                },
              ];
            }),
          ]),
        );
        if (state?.death) {
          (lists.deathHistory ??= []).push({
            text: `Died in Book ${volume.position}`,
            era: 'present',
            from: -1,
            origin: at(state.death.unit),
          });
        }
        cards.set(key, {
          tier,
          texts,
          lists,
          appearances: Math.min(3, state?.appearances ?? 0),
          seenPresent: true,
        });
        entry.tier = tier;
      }
      const finalCast = new Map(review.cast.flatMap(({ id, members }) => members.map((member) => [member, id])));
      const eventKey = (id: number) => identity.keys[finalCast.get(id) ?? id];
      const events = [...(seed?.events ?? [])];
      for (const event of book.events) {
        if (event.n < 0) continue;
        const where = event.where === null ? undefined : eventKey(event.where);
        const who = [...new Set(event.who.flatMap((id) => eventKey(id) ?? []))];
        if (![...who, where].some((key) => key !== undefined && carried.has(key))) continue;
        const stored: SeriesEvent = {
          id: event.n,
          origin: at(event.unit),
          text: event.text,
          who,
          where,
          weight: event.weight,
          era: event.era,
          ...(event.claim && { claim: event.claim }),
          ...(event.followed && { followed: ref(event.followed) }),
          ...(event.replaces !== undefined && { replaces: event.replaces }),
        };
        events.push(stored);
      }
      const narrator = book.narration?.identity;
      const narratorKey = narrator && identity.keys[book.index.route(narrator.head, book.index.units.length - 1)];
      const closing: ClosingState = {
        v: 1,
        volume,
        lineage: [...(seed?.lineage ?? []), ctx.subject.key],
        ledger,
        cards: Object.fromEntries(cards),
        events,
        ...(narrator && narratorKey && { narrator: { key: narratorKey, title: narrator.title } }),
      };
      const { json, reduced } = encodeClosing(closing);
      if (reduced || json.length > MAX_CLOSING_BYTES) {
        logger.warn(
          `[story_guide.series_closing] [end] jobId=${ctx.job.id} durationMs=${Date.now() - started} bytes=${json.length} reduced=${reduced} available=${json.length <= MAX_CLOSING_BYTES} - closing state size checked`,
        );
      }
      if (json.length > MAX_CLOSING_BYTES) return null;
      return { volume, lineage: closing.lineage, size: json.length, compressed: gzipSync(json).toString('base64') };
    },
  };
}
