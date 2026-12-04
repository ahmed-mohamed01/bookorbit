// From server/: node --import tsx src/modules/fork-story-guide/plus/bench/replay.ts JOB_OR_STEPS PAYLOAD OUT [BOOK_FILE]
// Use a complete fiction Plus export. The dev job ID uses export_steps.sh; a JSON export needs
// the captured section text (plus_snap.sh supplies it) or access to the original book file.
// BOOK_FILE overrides the exported path. Replay makes no model calls. Prompt edits need a fresh focus build
// to sample new answers. Older exports without request keys replay answer groups in their saved order.
// Append --rebuild-guises to replay merge and review from saved verdicts and review groups.
// Pass --seed STEPS_OR_JOB to replay a series volume using the earlier volume's closing state.
// With no arguments the original upstream comparison report is regenerated.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ForkStoryGuidePayload, StoryGuidePayloadV1 } from '@bookorbit/types';
import { readBookText } from '../../../story-guides/text/book-text-reader';
import { STORY_TEXT_EXTRACTION_VERSION } from '../../../story-guides/text/extraction-version';
import { storySections, storyTextKey } from '../../../story-guides/text/story-sections';
import { laterNames, linesUnits } from '../../../story-guides/pipeline/lines-step';
import { mergeNames } from '../../../story-guides/pipeline/merge-step';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import { profileProblem } from '../../../story-guides/pipeline/profiles-step';
import { applyReview, reviewGroups } from '../../../story-guides/pipeline/review-step';
import { storyLexicon } from '../../../story-guides/pipeline/story-lexicon';
import type {
  StoryLineChange,
  StoryLinesResult,
  StoryLinesThrough,
  StoryMergeResult,
  StoryNamesResult,
  StoryProfilesResult,
  StoryReviewResult,
} from '../../../story-guides/pipeline/story-guide.types';
import type { TextStepResult } from '../../../story-guides/pipeline/text-step';
import { junkNameFilter } from '../junk-names';
import { uniqueShortNamePairs, variantKey } from '../name-variants';
import { nonCharacterLines } from '../non-character-lines';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';
import { trimProfile } from '../profile-length';

import { replayCardPayload, replayResults, replaySeed, type ReplaySource, type StoredStep } from './card-replay';

export const BOOKS = ['bob', 'rot', 'super'] as const;
type Book = (typeof BOOKS)[number];
const directory = resolve(__dirname, '../../../../../../.sgplus/replay');
const read = (path: string): unknown => JSON.parse(readFileSync(resolve(directory, path), 'utf8'));

export function readReplay(book: Book) {
  const steps = read(`${book}_upstream.steps.json`) as StoredStep[];
  const payload = read(`${book}_upstream.payload.json`) as StoryGuidePayloadV1;
  function units<T>(id: string): Map<string, T> {
    return new Map(steps.filter(({ step, outcome }) => step === id && outcome === 'ok').map(({ unit, result }) => [unit, result as T]));
  }
  function required<T>(step: string, unit: string): T {
    const result = units<T>(step).get(unit);
    assert(result !== undefined, `${book} is missing ${step}/${unit}`);
    return result;
  }
  return {
    payload,
    text: required<TextStepResult>('text', 'book'),
    names: units<StoryNamesResult>('names'),
    savedMerge: required<StoryMergeResult>('merge', 'book'),
    savedReview: required<StoryReviewResult>('review', 'cast'),
    lines: units<StoryLinesResult>('lines'),
    profiles: units<StoryProfilesResult>('profiles'),
  };
}

type Replay = ReturnType<typeof readReplay>;

interface EntityView {
  name: string;
  kind: StoryGuidePayloadV1['entities'][number]['kind'];
  names: string[];
  hasText: boolean;
}

function measures(entities: EntityView[], junk: (name: string) => boolean) {
  const seen = new Map<string, number>();
  const usedNames = new Map<string, number>();
  let duplicates = 0;
  for (const entity of entities) {
    const key = variantKey(entity.name);
    const prior = seen.get(key) ?? 0;
    duplicates += prior;
    seen.set(key, prior + 1);
    for (const name of new Set(entity.names.map(nameKey))) usedNames.set(name, (usedNames.get(name) ?? 0) + 1);
  }
  const characters = entities.filter(({ kind }) => kind === 'character');
  duplicates += uniqueShortNamePairs(characters).filter(([a, b]) => variantKey(a.name) !== variantKey(b.name)).length;
  const shared = [...usedNames].filter(([, count]) => count > 1).sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'en'));
  return {
    entities: entities.length,
    characters: characters.length,
    nonCharacters: entities.length - characters.length,
    withText: entities.filter(({ hasText }) => hasText).length,
    nonCharactersWithText: entities.filter(({ kind, hasText }) => kind !== 'character' && hasText).length,
    duplicates,
    sharedNames: shared.length,
    sharedExamples: shared.slice(0, 5).map(([name, count]) => `${name} (${count})`),
    labels: entities.filter(({ name }) => junk(name)).length,
  };
}

const tracked = [
  ['Beth', 'Sabetha'],
  ['Locke Lamora', 'Locke'],
  ['Lazari', 'Locke'],
  ['Sebastian Lazari', 'Locke'],
] as const;

function nameAnchors(payload: StoryGuidePayloadV1) {
  const members = payload.entities.flatMap((entity) => [entity, ...entity.joins]);
  return new Map(members.map((member) => [nameKey(member.name), new Set(member.names.map(({ text }) => nameKey(text)))]));
}

function baselineMetrics(replay: Replay, junk: (name: string) => boolean) {
  return measures(
    replay.payload.entities.map((entity) => {
      const members = [entity, ...entity.joins];
      return {
        name: entity.name,
        kind: entity.kind,
        names: members.flatMap(({ names }) => names.map(({ text }) => text)),
        hasText: members.some(({ lines, profiles }) => lines.length > 0 || Boolean(profiles?.length)),
      };
    }),
    junk,
  );
}

function replayCode(replay: Replay, junk: (name: string) => boolean, fixes: boolean) {
  const { text, names, savedMerge, savedReview, lines, profiles, payload } = replay;
  const lexicon = storyLexicon(payload.language);
  const base = fixes ? mergePlusNames(text.passages, names, lexicon) : null;
  const merge = base ?? mergeNames(text.passages, names, lexicon);
  const byName = new Map(merge.entities.map((entity) => [nameKey(entity.name), entity.id]));
  const remap = savedMerge.entities.map((entity) => byName.get(nameKey(entity.name)));
  const groups = reviewGroups(
    savedReview.groups.map(({ ids, modelFrom }) => ({
      ids: ids.flatMap((id) => (remap[id] === undefined ? [] : [remap[id]])),
      from: modelFrom,
    })),
    merge,
    text,
  );
  const review = base ? applyPlusReview(groups, base, text, lexicon) : applyReview(groups, merge, text, lexicon);
  const { units, unitOf } = linesUnits(text);
  const indexes = new Map(units.map(({ id, index }) => [id, index]));
  const joins = new Map(review.joins.map((join) => [join.member, join]));
  const anchors = nameAnchors(payload);
  const shownNames = merge.entities.map((entity) => {
    const anchored = anchors.get(nameKey(entity.name));
    return entity.names.filter((name) => anchored?.has(name.key)).map(({ text: name }) => name);
  });
  const withText = new Set<number>();
  const date = (at: StoryLinesThrough) => indexes.get(at.part === null ? `c${at.chapter}` : `c${at.chapter}p${at.part}`)!;
  const mark = (change: StoryLineChange, index: number) => {
    const id = remap[change.entity];
    if (id === undefined) return false;
    const join = joins.get(id);
    const shownId = fixes && join && unitOf.get(join.at.passage)! <= index ? join.into : id;
    if (shownNames[shownId].length === 0) return false;
    withText.add(shownId);
    return true;
  };
  for (const result of lines.values()) for (const line of result.lines) mark(line, date(result.through));
  let kept = 0;
  let tooLong = 0;
  let recovered = 0;
  for (const result of profiles.values()) {
    const index = date(result.through);
    kept += result.profiles.filter((profile) => mark(profile, index)).length;
    for (const drop of result.dropped) {
      if (drop.reason !== 'too-long' || remap[drop.entity] === undefined) continue;
      const profile = fixes ? trimProfile(drop.text) : null;
      if (profile && !profileProblem(profile, laterNames(index, text, merge, lexicon)) && mark(drop, index)) {
        recovered++;
        kept++;
      } else {
        tooLong++;
      }
    }
  }
  if (fixes) {
    for (const [, result] of nonCharacterLines(text, merge, review)) {
      for (const line of result.lines) if (shownNames[line.entity].length > 0) withText.add(line.entity);
    }
  }
  const metrics = measures(
    review.cast.flatMap(({ id, members, name, kind }) =>
      shownNames[id].length > 0
        ? [
            {
              name,
              kind,
              names: members.flatMap((member) => shownNames[member]),
              hasText: members.some((member) => withText.has(member)),
            },
          ]
        : [],
    ),
    junk,
  );
  const section = new Map(text.passages.map(({ id, s }) => [id, s]));
  const joinSections = tracked.map(([member, head]) => {
    const id = byName.get(nameKey(member));
    const join = id === undefined ? undefined : joins.get(id);
    return join && merge.entities[join.into].name === head ? (section.get(join.at.passage) ?? null) : null;
  });
  return { merge, review, metrics, kept, tooLong, recovered, joinSections };
}

export function compareReplay(book: Book) {
  const replay = readReplay(book);
  const junk = junkNameFilter(Array.from(replay.names.values()).flatMap(({ entries }) => entries.map(({ name }) => name)));
  const noFixes = replayCode(replay, junk, false);
  const upstream = {
    metrics: baselineMetrics(replay, junk),
    kept: replay.payload.entities.reduce(
      (sum, entity) => sum + [entity, ...entity.joins].reduce((n, member) => n + (member.profiles?.length ?? 0), 0),
      0,
    ),
    tooLong: [...replay.profiles.values()].reduce((sum, result) => sum + result.dropped.filter(({ reason }) => reason === 'too-long').length, 0),
    recovered: 0,
    joinSections: tracked.map(
      ([member, head]) => replay.payload.entities.find(({ name }) => name === head)?.joins.find(({ name }) => name === member)?.at.s ?? null,
    ),
  };
  assert(isDeepStrictEqual(noFixes.merge, replay.savedMerge), `${book} upstream merge replay diverged`);
  assert(isDeepStrictEqual(noFixes.review, replay.savedReview), `${book} upstream review replay diverged`);
  const { metrics, kept, tooLong, recovered, joinSections } = noFixes;
  assert.deepEqual({ metrics, kept, tooLong, recovered, joinSections }, upstream, `${book} Plus with fixes disabled vs shipped upstream`);
  return { upstream, plus: replayCode(replay, junk, true) };
}

function report(): string {
  const out = [
    '# Story Guide Plus replay',
    '',
    'Identity passed for Bob, RoT and Super. Plus with fixes disabled matched upstream on every metric. Replayed upstream merge and review matched their saved results, and the payload-derived metrics matched the shipped payload.',
    '',
    'Raw section text is unavailable. Counts use replayed merge, review, line and profile results, with the shipped payload identifying which original names could be anchored. Plus join sections come from passage positions. Section indexes are zero-based.',
    '',
    'Plus reuses saved line and profile updates on the surviving entries. The profile counts include saved length drops that can be trimmed and pass the replay checks. The fixtures omit the original answers before upstream rewrites, so these counts cannot measure rewrite savings.',
    '',
  ];
  for (const book of BOOKS) {
    const { upstream, plus } = compareReplay(book);
    const row = (label: string, a: string | number, b: string | number) => out.push(`| ${label} | ${a} | ${b} |`);
    out.push(`## ${{ bob: 'Bob', rot: 'RoT', super: 'Super' }[book]}`, '', '| Metric | Upstream | Plus |', '| --- | ---: | ---: |');
    const a = upstream.metrics;
    const b = plus.metrics;
    row('Entities', a.entities, b.entities);
    row('Characters', a.characters, b.characters);
    row('Non-characters', a.nonCharacters, b.nonCharacters);
    row('Entities with text at book end', a.withText, b.withText);
    row('Non-characters with text', a.nonCharactersWithText, b.nonCharactersWithText);
    row('Duplicate pairs left', a.duplicates, b.duplicates);
    row('Names carried by multiple entities', a.sharedNames, b.sharedNames);
    row('Shared name examples', a.sharedExamples.join(', ') || 'None', b.sharedExamples.join(', ') || 'None');
    row('Numbered labels or single letters', a.labels, b.labels);
    row('Profile updates kept', upstream.kept, plus.kept);
    row('Profile updates dropped as too long', upstream.tooLong, plus.tooLong);
    row('Profile updates recovered by trimming', upstream.recovered, plus.recovered);
    if (book === 'rot') {
      tracked.forEach(([member, head], index) =>
        row(`Join section for ${member} into ${head}`, upstream.joinSections[index] ?? 'No join', plus.joinSections[index] ?? 'No join'),
      );
    }
    out.push('');
  }
  return out.join('\n');
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function loadSteps(input: string): StoredStep[] {
  if (!uuid.test(input)) return JSON.parse(readFileSync(input, 'utf8')) as StoredStep[];
  const temp = mkdtempSync(join(tmpdir(), 'sg-plus-replay-'));
  try {
    const out = join(temp, 'steps.json');
    execFileSync(resolve(directory, '../bench/export_steps.sh'), [input, out], { stdio: 'inherit' });
    return JSON.parse(readFileSync(out, 'utf8')) as StoredStep[];
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function sourceText(steps: StoredStep[], override?: string): Promise<ReplaySource & { raw: [number, string][] }> {
  const results = replayResults(steps);
  const text = results.get('text')?.get('book') as TextStepResult | undefined;
  assert(text, 'Missing text/book. Export the complete job; partial reports cannot be replayed.');
  for (const [step, unit] of [
    ['merge', 'book'],
    ['review', 'cast'],
  ]) {
    assert(results.get(step)?.has(unit), `Missing ${step}/${unit}. Export the complete job.`);
  }
  const source = results.get('bench-source')?.get('book') as ReplaySource | undefined;
  if (!override && source?.raw) return { raw: source.raw };
  const path = override ?? source?.path;
  assert(path, 'Pass the original book file as the fourth argument or use an export with captured section text.');
  const book = await readBookText(path);
  const key = storyTextKey(book, storySections(book), STORY_TEXT_EXTRACTION_VERSION);
  assert(key === text.key, 'The original book file no longer matches the exported text step');
  const sections = new Set(text.chapters.map(({ s }) => s));
  return { raw: book.sections.filter(({ index }) => sections.has(index)).map(({ index, text }) => [index, text]) };
}

async function main(args: string[]) {
  if (!args.length) {
    writeFileSync(resolve(directory, 'results.md'), report());
    return;
  }
  if (args[0] === '--capture-source' && args.length === 2) {
    const path = args[1];
    const steps = loadSteps(path);
    const source = await sourceText(steps);
    const captured = steps.filter(({ step }) => step !== 'bench-source');
    captured.push({ step: 'bench-source', unit: 'book', result: source });
    writeFileSync(path, JSON.stringify(captured) + '\n');
    return;
  }
  const usage = 'Usage: replay.ts JOB_OR_STEPS PAYLOAD OUT [BOOK_FILE] [--rebuild-guises] [--seed STEPS_OR_JOB]';
  const seedAt = args.indexOf('--seed');
  const seedInput = seedAt === -1 ? undefined : args[seedAt + 1];
  if (seedAt !== -1) {
    assert(seedInput && !seedInput.startsWith('--'), usage);
    args.splice(seedAt, 2);
  }
  const rebuildGuises = args.at(-1) === '--rebuild-guises';
  if (rebuildGuises) args = args.slice(0, -1);
  assert((args.length === 3 || args.length === 4) && !args.includes('--seed'), usage);
  const [input, payloadPath, out, book] = args;
  const steps = loadSteps(input);
  const payload = JSON.parse(readFileSync(payloadPath, 'utf8')) as ForkStoryGuidePayload;
  const seed = seedInput ? replaySeed(loadSteps(seedInput)) : undefined;
  const source = await sourceText(steps, book);
  const replayed = await replayCardPayload(steps, payload, new Map(source.raw), rebuildGuises, seed);
  writeFileSync(out, JSON.stringify(replayed, null, 2) + '\n');
  if (seed) {
    const cardSections = ({ entities }: ForkStoryGuidePayload) =>
      new Map(entities.flatMap((entity) => [entity, ...entity.joins].flatMap(({ key, card }) => (card ? [[key, card.sections] as const] : []))));
    const before = cardSections(payload);
    const after = cardSections(replayed);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((key) => !isDeepStrictEqual(before.get(key), after.get(key))).length;
    const eventsMatch = isDeepStrictEqual(payload.events, replayed.events);
    console.log(
      `Seeded replay ${changed === 0 && eventsMatch ? 'matches' : 'differs'}: changed card sections=${changed}, events match=${eventsMatch}`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
