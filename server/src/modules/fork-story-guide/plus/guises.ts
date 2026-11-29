import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { AiUnitSkipped, type AiStep, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { aiErrorCode } from '../../ai-jobs/ai-jobs.ports';
import { validateJson } from '../../ai/ai-json';
import { askForJson } from '../../story-guides/pipeline/json-reply';
import { entityKind } from '../../story-guides/pipeline/merge-step';
import { nameKey, ownWords } from '../../story-guides/pipeline/name-text';
import { namesResults } from '../../story-guides/pipeline/step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { PassageSpan, StoryMergedEntity, StoryMergedName, StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';
import { filterJunkNames } from './junk-names';
import { compareSpans } from './member-dates';
import { mergePlusNames, type PlusMergeResult } from './plus-merge';
import { plusTextResult } from './plus-mode';
import { pairReveal } from './reveal-dates';

export type GuiseType = 'persona' | 'role' | 'invented';

export interface GuiseVerdict {
  names: string[];
  type: GuiseType;
  of?: string[];
  from: number;
}

export interface PlusGuise {
  entity: number;
  type: GuiseType;
  of: number[];
  linkAt?: PassageSpan;
  wearerLinks?: { of: number; at: PassageSpan }[];
  fromChapter: number;
}

interface Candidate {
  names: StoryMergedName[];
  wearer?: StoryMergedEntity;
  first: number;
  coEntries: number;
  alone: number;
  firstCoEntry?: number;
  notes: string[];
  snippets: string[];
}

function families(names: StoryMergedName[], lexicon: ReturnType<typeof storyLexicon>): StoryMergedName[][] {
  const groups: { words: Set<string>; names: StoryMergedName[] }[] = [];
  for (const name of names) {
    const words = new Set(ownWords(name.text, lexicon));
    const group = { words, names: [name] };
    for (let index = groups.length - 1; index >= 0; index--) {
      const other = groups[index];
      if (![...other.words].some((word) => words.has(word))) continue;
      for (const word of other.words) words.add(word);
      group.names.push(...other.names);
      groups.splice(index, 1);
    }
    groups.push(group);
  }
  return groups.map(({ names }) => names);
}

function sightings(passages: readonly StoryPassage[], names: ReadonlyMap<string, StoryNamesResult>) {
  const byKey = new Map<string, { entry: StoryNamesResult['entries'][number]; passage: StoryPassage; spelling: string }[]>();
  for (const passage of passages) {
    for (const entry of names.get(passage.id)?.entries ?? []) {
      for (const spelling of [entry.name, ...entry.aliases]) {
        const key = nameKey(spelling);
        if (!entry.at[spelling]) continue;
        const list = byKey.get(key) ?? [];
        list.push({ entry, passage, spelling });
        byKey.set(key, list);
      }
    }
  }
  return byKey;
}

export function guiseCandidates(
  merge: PlusMergeResult,
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  lexicon = ENGLISH_STORY_LEXICON,
): Candidate[] {
  const grounded = filterJunkNames(names);
  const placedAliases = new Map<number, Map<string, StoryMergedName>>();
  for (const passage of passages) {
    const placement = merge.placement[passage.id];
    if (!placement) continue;
    for (const entry of grounded.get(passage.id)?.entries ?? []) {
      const wearer = placement[nameKey(entry.name)];
      if (wearer === undefined) continue;
      const aliases = placedAliases.get(wearer) ?? new Map<string, StoryMergedName>();
      for (const spelling of entry.aliases) {
        const key = nameKey(spelling);
        const at = entry.at[spelling];
        if (at && placement[key] === wearer && !aliases.has(key)) aliases.set(key, { key, text: at.text, at });
      }
      placedAliases.set(wearer, aliases);
    }
  }
  const words = new Map<string, Set<number>>();
  const firstFamily = new Map<string, number>();
  const candidates: { names: StoryMergedName[]; wearer?: StoryMergedEntity; nearby?: number }[] = [];
  for (const entity of merge.entities) {
    if (entityKind(entity) !== 'character') continue;
    // Merge may omit a full alias already anchored as another person, even in a checked co-entry.
    const spellings = new Map((merge.aliasEvidence[entity.id] ?? entity.names).map((name) => [name.key, name]));
    for (const [key, alias] of placedAliases.get(entity.id) ?? []) if (!spellings.has(key)) spellings.set(key, alias);
    for (const family of families([...spellings.values()], lexicon)) {
      if (family.some(({ key }) => key === nameKey(entity.name))) continue;
      candidates.push({ names: family, wearer: entity });
      for (const word of family.flatMap(({ text }) => ownWords(text, lexicon))) {
        if (!firstFamily.has(word)) firstFamily.set(word, candidates.length - 1);
        const ids = words.get(word) ?? new Set();
        ids.add(entity.id);
        words.set(word, ids);
      }
    }
  }
  for (const entity of merge.entities) {
    const kind = entityKind(entity);
    if (kind !== 'character' && kind !== 'idea') continue;
    if (ownWords(entity.name, lexicon).some((word) => [...(words.get(word) ?? [])].some((id) => id !== entity.id))) {
      candidates.push({ names: entity.names, nearby: Math.min(...ownWords(entity.name, lexicon).flatMap((word) => firstFamily.get(word) ?? [])) });
    }
  }

  const byKey = sightings(passages, grounded);
  const order = new Map(passages.map(({ id }, index) => [id, index]));
  return candidates
    .map((candidate, index) => ({ candidate, order: candidate.nearby === undefined ? index : candidate.nearby + 0.5 }))
    .sort((a, b) => a.order - b.order)
    .flatMap(({ candidate: { names, wearer } }) => {
      const keys = new Set(names.map(({ key }) => key));
      const wearerNames = wearer?.names.filter(({ key }) => !keys.has(key)) ?? [];
      const wearerKeys = new Set(wearerNames.map(({ key }) => key));
      const seen = names.flatMap(({ key }) => byKey.get(key) ?? []).sort((a, b) => order.get(a.passage.id)! - order.get(b.passage.id)!);
      if (!seen.length) return [];
      const co = seen.filter(
        ({ entry, passage }) =>
          wearer &&
          [entry.name, ...entry.aliases].some((name) => wearerKeys.has(nameKey(name)) && merge.placement[passage.id]?.[nameKey(name)] === wearer.id),
      );
      const coByPassage = new Map(co.map((item) => [item.passage.id, item]));
      const notes = [...new Set([seen[0], seen.at(-1)!, ...[...coByPassage.values()].slice(0, 2)].map(({ entry }) => entry.what).filter(Boolean))];
      const withBoth = [...new Set(seen.map(({ passage }) => passage))];
      const snippets: string[] = [];
      if (wearerNames.length) {
        for (const passage of withBoth) {
          const found = pairReveal([passage], names, wearerNames, passage.chapter, 40);
          if (found && !found.endOfChapter) snippets.push(found.at.text);
          if (snippets.length === 2) break;
        }
      }
      return [
        {
          names,
          wearer,
          first: seen[0].passage.chapter,
          coEntries: coByPassage.size,
          alone: new Set(
            seen.filter(({ passage, entry }) => !coByPassage.has(passage.id) && keys.has(nameKey(entry.name))).map(({ passage }) => passage.id),
          ).size,
          firstCoEntry: co[0]?.passage.chapter,
          notes,
          snippets,
        },
      ];
    });
}

const SYSTEM = `Below are names from one novel. Each numbered item is a set of names that the book uses for someone
who also goes by other names, or for someone who may not be a real person in the story. For each
item you get the names, the names of the person they were found with, short notes written chapter
by chapter, and lines from the book.

Decide what each item is.

persona: an identity a person puts on. All three must hold: the person chose to appear under this
name; some people in the story who use the name are not meant to know who is behind it; and it
comes with a life that is not the person's own, such as a made-up past, trade, rank, family or
manner. A spy's cover, a con artist's false name, a masked avenger and a fugitive's new life are
personas.

role: a part someone plays in a play, a game or a tale told inside the story. Everyone present
knows it is a performance.

invented: someone who does not exist in the story's world. A person made up for a lie or a cover
story. Nobody goes about as them.

same: anything else. A nickname, pet name, title, rank, epithet, short form, birth name, married
name, name in another language or other spelling is the same person, because the people who use it
know who they mean. When the notes and lines do not clearly show one of the three kinds above,
answer same.

For a persona or a role give "of": the name of the person behind it, copied from the item. For an
invented person give "of" only when they belong to one persona's cover story: then it is that
persona's name. Two items that are one identity under two names (a first cover name and a grander
one built on it) get the same "with" number.

"from" is the chapter in which the book first shows the reader what the item is. Use the first
chapter it appears in when the reader knows from the start.

Use only what is given here. Never use knowledge of the book, its series or adaptations.
Answer with JSON only: {"items":[{"n":1,"type":"persona","of":"...","with":3,"from":8}]}
Leave out items that are "same".`;

const schema = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer' },
          type: { type: 'string', enum: ['persona', 'role', 'invented', 'same'] },
          of: { type: 'string' },
          with: { type: 'integer' },
          from: { type: 'integer' },
        },
        required: ['n', 'type', 'from'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

interface AnswerItem {
  n: number;
  type: GuiseType | 'same';
  of?: string;
  with?: number;
  from: number;
}
interface GuiseAnswer {
  verdicts: GuiseVerdict[];
}

function readVerdicts(candidates: Candidate[], items: AnswerItem[], lastChapter: number): GuiseAnswer {
  const groups = new Map<string, GuiseVerdict>();
  const invented: GuiseVerdict[] = [];
  const seen = new Set<number>();
  for (const { n, type, of, with: group, from } of [...items].sort((a, b) => a.n - b.n)) {
    const candidate = candidates[n - 1];
    if (!candidate || type === 'same' || seen.has(n)) continue;
    const keys = candidate.names.map(({ key }) => key);
    const wearer = candidate.wearer;
    const wearerNames = wearer?.names.filter(({ key }) => !keys.includes(key)) ?? [];
    const date = Math.max(candidate.first, Math.min(lastChapter, from));
    if (type === 'invented') {
      if (!wearer) {
        seen.add(n);
        invented.push({ names: keys, type, from: date, ...(of !== undefined && { of: [nameKey(of)] }) });
      }
      continue;
    }
    if (wearer ? !of || !wearerNames.some(({ key }) => key === nameKey(of)) : type !== 'role' || of !== undefined) continue;
    seen.add(n);
    const key = group === undefined ? `item:${n}` : `group:${type}:${group}`;
    const prior = groups.get(key);
    const wearers = wearer ? [nameKey(wearer.name)] : [];
    groups.set(key, {
      names: [...new Set([...(prior?.names ?? []), ...keys])],
      type,
      of: [...new Set([...(prior?.of ?? []), ...wearers])],
      from: Math.min(prior?.from ?? date, date),
    });
  }
  return { verdicts: [...groups.values(), ...invented] };
}

const guiseUnitIndex = (id: string) => (id === 'book' ? 0 : Number(id.slice(4)) - 1);

export function guiseVerdicts(results: ReadonlyMap<string, unknown>): GuiseVerdict[] {
  const verdicts = ([...results] as [string, GuiseAnswer][])
    .sort(([a], [b]) => guiseUnitIndex(a) - guiseUnitIndex(b))
    .flatMap(([, answer]) => answer.verdicts);
  const personaNames = new Set(verdicts.filter(({ type }) => type === 'persona').flatMap(({ names }) => names));
  return verdicts.filter(({ type, of }) => type !== 'invented' || !of || of.every((key) => personaNames.has(key)));
}

const logger = new Logger('StoryGuidePlus');

export function guisesStep(): AiStep<StoryGuideSubject> {
  type Context = Parameters<AiStep<StoryGuideSubject>['units']>[0];
  const cache = new WeakMap<AbortSignal, Candidate[][]>();
  function batches(ctx: Context) {
    const text = plusTextResult(ctx);
    if (text.mode === 'nonfiction') return [];
    const existing = cache.get(ctx.signal);
    if (existing) return existing;
    const names = namesResults(ctx);
    const lexicon = storyLexicon(ctx.subject.text.language);
    const candidates = guiseCandidates(mergePlusNames(text.passages, names, lexicon), text.passages, names, lexicon);
    const chunks: Candidate[][] = [];
    for (let index = 0; index < candidates.length; index += 40) chunks.push(candidates.slice(index, index + 40));
    cache.set(ctx.signal, chunks);
    return chunks;
  }
  function request(candidates: Candidate[]): AiStepRequest {
    return {
      system: SYSTEM,
      schema,
      effort: 'minimal',
      maxOutputTokens: 1500,
      user: JSON.stringify(
        candidates.map(({ names, wearer, ...evidence }, index) => ({
          n: index + 1,
          names: names.map(({ text }) => text),
          wearer: wearer?.names.filter(({ key }) => !names.some((name) => name.key === key)).map(({ text }) => text),
          ...evidence,
        })),
      ),
    };
  }
  const batch = (ctx: Context, id: string) => batches(ctx)[guiseUnitIndex(id)];
  return {
    id: 'guises',
    version: 2,
    slot: 'fast',
    dependsOn: ['text', 'names'],
    optional: true,
    units: (ctx) => batches(ctx).map((_, index) => ({ id: index ? `book${index + 1}` : 'book' })),
    fingerprint: (ctx, { id }) => hashOf(request(batch(ctx, id))),
    async run(ctx, { id }) {
      const candidates = batch(ctx, id);
      const started = Date.now();
      const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId} unit=${id}`;
      logger.log(`[story_guide.plus_guises] [start] ${ids} candidates=${candidates.length} - classifying name families`);
      try {
        const lastChapter = plusTextResult(ctx).chapters.at(-1)!.number;
        const classify = async (part: Candidate[]) => {
          const items = await askForJson(ctx, request(part), (answer) => (validateJson(answer, schema) ? null : (answer.items as AnswerItem[])));
          return readVerdicts(part, items, lastChapter);
        };
        let answer: Awaited<ReturnType<typeof classify>>;
        try {
          answer = await classify(candidates);
        } catch (error) {
          const cutShort = aiErrorCode(error) === 'too-long' || (error instanceof AiUnitSkipped && error.reason === 'too-long');
          if (!cutShort || candidates.length < 2 || ctx.signal.aborted) throw error;
          const middle = Math.ceil(candidates.length / 2);
          const left = await classify(candidates.slice(0, middle));
          const right = await classify(candidates.slice(middle));
          answer = { verdicts: [...left.verdicts, ...right.verdicts] };
        }
        logger.log(
          `[story_guide.plus_guises] [end] ${ids} durationMs=${Date.now() - started} verdicts=${answer.verdicts.length} - name families classified`,
        );
        return answer;
      } catch (error) {
        const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
        logger.warn(
          `[story_guide.plus_guises] [fail] ${ids} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="${message}" - name family classification failed`,
        );
        const code = aiErrorCode(error);
        if (!ctx.signal.aborted && (code === 'bad-request' || code === 'provider-down')) throw new AiUnitSkipped('invalid-json');
        throw error;
      }
    },
  };
}

export function splitGuises(
  merge: PlusMergeResult,
  verdicts: readonly GuiseVerdict[],
  names: ReadonlyMap<string, StoryNamesResult>,
  passages: readonly StoryPassage[],
  lexicon = ENGLISH_STORY_LEXICON,
): PlusMergeResult {
  if (!verdicts.length) return merge;
  const entities = [...merge.entities];
  const aliasEvidence = [...merge.aliasEvidence];
  const placement = { ...merge.placement };
  const byName = new Map(entities.map(({ name, id }) => [nameKey(name), id]));
  const order = new Map(passages.map(({ id }, index) => [id, index]));
  const byKey = sightings(passages, names);
  const guises: PlusGuise[] = [];
  const personaIds = new Map<string, number>();
  for (const verdict of [...verdicts.filter(({ type }) => type !== 'invented'), ...verdicts.filter(({ type }) => type === 'invented')]) {
    const { type, from } = verdict;
    const family = new Set(verdict.names);
    const of = [
      ...new Set(
        (verdict.of ?? []).flatMap((key) => {
          const id = (type === 'invented' ? personaIds : byName).get(key);
          return id === undefined ? [] : [id];
        }),
      ),
    ];
    const wearers = new Set(type === 'invented' ? [] : of);
    const existing = [...family]
      .flatMap((key) => {
        const id = byName.get(key);
        return id === undefined || wearers.has(id) || guises.some(({ entity }) => entity === id) ? [] : [entities[id]];
      })
      .sort((a, b) => b.passages.length - a.passages.length || a.id - b.id)[0];
    if (!wearers.size) {
      if (existing && type !== 'persona') guises.push({ entity: existing.id, type, of, fromChapter: from });
      continue;
    }
    const id = existing?.id ?? entities.length;
    const seen = [...family]
      .flatMap((key) =>
        (byKey.get(key) ?? [])
          .filter(({ entry, passage }) => {
            const placed = merge.placement[passage.id];
            const owner = placed?.[nameKey(entry.name)];
            return owner !== undefined && (wearers.has(owner) || family.has(nameKey(entry.name)) || family.has(nameKey(entities[owner].name)));
          })
          .map((record) => ({ ...record, key, at: record.entry.at[record.spelling] })),
      )
      .sort((a, b) => compareSpans(order, a.at, b.at));
    const wearerLinks = new Map<number, PassageSpan>();
    for (const { entry, passage, at } of seen) {
      for (const spelling of [entry.name, ...entry.aliases]) {
        const key = nameKey(spelling);
        const wearer = merge.placement[passage.id]?.[key];
        if (!family.has(key) && wearers.has(wearer) && !wearerLinks.has(wearer)) wearerLinks.set(wearer, at);
      }
    }
    const linkAt = wearerLinks.values().next().value;
    if (!seen.length || (!existing && !linkAt)) continue;
    const supported = new Map<string, { name: StoryMergedName; passages: Set<string> }>();
    const what: StoryMergedEntity['what'] = [];
    const kinds: StoryMergedEntity['kinds'] = [];
    const placed = new Set<string>();
    const notes = new Set<StoryNamesResult['entries'][number]>();
    for (const { key, at, entry, passage } of seen) {
      const record = supported.get(key) ?? { name: { key, at, text: at.text }, passages: new Set() };
      record.passages.add(passage.id);
      supported.set(key, record);
      const local = placement[passage.id];
      if (local === merge.placement[passage.id]) placement[passage.id] = { ...local };
      placement[passage.id][key] = id;
      if (!placed.has(passage.id))
        kinds.push({ passage: passage.id, kind: type === 'persona' ? 'character' : entityKind(existing ?? entities[of[0]]) });
      placed.add(passage.id);
      if (family.has(nameKey(entry.name)) && !notes.has(entry)) {
        what.push({ passage: passage.id, text: entry.what });
        notes.add(entry);
      }
    }
    const ranked = [...supported.values()].sort((a, b) => b.passages.size - a.passages.size);
    const main = ranked.find(({ name }) => ownWords(name.text, lexicon).length >= 2) ?? ranked[0];
    const moved = new Map([...supported.values()].map(({ name }) => [name.key, name]));
    for (const name of existing?.names ?? []) if (!moved.has(name.key)) moved.set(name.key, name);
    entities[id] = {
      id,
      name: main.name.text,
      names: [...moved.values()],
      first: seen[0].passage.id,
      passages: [...placed],
      kinds,
      what,
      ...(existing?.narrated && { narrated: existing.narrated }),
    };
    aliasEvidence[id] = null;
    for (const wearer of wearers) {
      const current = entities[wearer];
      entities[wearer] = { ...current, names: current.names.filter(({ key }) => !family.has(key)) };
      if (aliasEvidence[wearer]) aliasEvidence[wearer] = aliasEvidence[wearer]!.filter(({ key }) => !family.has(key));
    }
    if (type === 'persona') for (const key of family) personaIds.set(key, id);
    guises.push({
      entity: id,
      type,
      of,
      ...(linkAt && { linkAt }),
      ...(of.length > 1 && { wearerLinks: [...wearerLinks].map(([of, at]) => ({ of, at })) }),
      fromChapter: from,
    });
  }
  return guises.length ? { ...merge, entities, aliasEvidence, placement, guises } : merge;
}
