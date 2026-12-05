import { splitWhileTooLong } from '../../ai-jobs/ai-split';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { AiRunContext, AiStep } from '../../ai-jobs/ai-feature';
import { askForJson } from '../../story-guides/pipeline/json-reply';
import { locateName, nameKey, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { checkNames, entryKind, namesAiStep, namesRequest, readNamesAnswer, type NamesAnswer } from '../../story-guides/pipeline/names-step';
import { mergeResult, passageById, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { PassageSpan, StoryNameEntry, StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';
import { narratorFill, readTiesAnswer, TIES_SYSTEM, tiesCast } from '../../story-guides/pipeline/ties-step';
import { checkPlusTies, type PlusTiesResult } from './fiction-ties';
import { nonfictionNamesRequest } from './nonfiction-prompts';
import { orderedNamesResults } from './ordered-names';
import { plusTextResult } from './plus-mode';
import type { NarratorNames, PlusNarratorReview } from './narrator-ledger';
import { filterJunkNames } from './junk-names';
import { splitMisreadNarrator, type PlusMergeResult } from './plus-merge';

interface PassageRead extends NarratorNames {
  relations: unknown[];
  literalRelations?: true;
}

const PLUS_NAMES_ANSWER_TOKENS = 6000;

const familyTies = new Set([
  'parent_of',
  'grandparent_of',
  'sibling_of',
  'spouse_of',
  'betrothed_to',
  'aunt_or_uncle_of',
  'cousin_of',
  'relative_of',
]);

export const FICTION_PLUS_TYPE_LINES =
  '- protects (a guards or keeps b safe as a lasting duty, such as a bodyguard or guardian. Invented example: "Oskar has guarded Countess Ilse since her birth" gives Oskar protects Countess Ilse)\n' +
  '- distrusts (a holds a lasting suspicion of b that the passage makes plain. Invented example: "Brannoc never trusted the Harbour Guild" gives Brannoc distrusts Harbour Guild)\n' +
  '- opposes (people or groups working against each other through the plot: attackers and their targets, hunters and their quarry, warring factions; it may be shown by what they do. Invented example: "the Ashen riders hunted Tamsin across the moor" gives Ashen riders opposes Tamsin)\n' +
  '- likes, dislikes (a person\'s lasting liking or aversion for a thing, place, group, show or idea, never for a person. Invented example: "Pell adored the old lighthouse" gives Pell likes old lighthouse)\n' +
  '- written_by, designed_by, built_by, founded_by, led_by, discovered_by (a work, machine, place, group or other creation and the person or group who wrote, designed, built, founded, led or discovered it; use the one verb the text states. Invented example: "the Lantern Order, which Mother Sabeth founded" gives Lantern Order founded_by Mother Sabeth)\n';

export const FICTION_RELATION_RULES =
  '- owns also covers a person or company owning a being, such as a company that owns its units.\n' +
  '- opposes is the one exception to "a relationship is a lasting tie, not something that happens in one scene" and to "never from how they act in one scene": sides set against each other by what they do are opposes. enemy_of keeps its plain-words rule.\n' +
  '- List every lasting relationship the passage makes plain between your entries, up to 12. Give a quote that names at least one side, preferably both.\n' +
  '- A relation stated only inside a disguise, cover story, lie or false introduction is not a relation.\n' +
  '- Outside dialogue, "I", "me" and "my" are the narrating voice and may be a side: write that side as "I" when the passage does not name the narrator. For a character speaking in dialogue, use the speaker\'s name.';

function literalPassageRelations(relations: readonly unknown[]): unknown[] {
  return relations.filter((item) => {
    const relation = item as Record<string, unknown> | null;
    const type = (typeof relation?.type === 'string' ? relation.type : '').split(':').at(-1)!.trim().toLowerCase();
    return !familyTies.has(type) || relation?.literal === true;
  });
}

function checkNonfictionNames(answer: NamesAnswer, passage: StoryPassage): StoryNamesResult {
  const entries = new Map<string, StoryNameEntry>();
  const word = new RegExp(WORD_CHAR, 'u');
  const wordEnds = new RegExp(`${WORD_CHAR}$`, 'u');
  const wordStarts = new RegExp(`^${WORD_CHAR}`, 'u');
  const locate = (name: string): PassageSpan | null => {
    if (!word.test(name)) return null;
    const found = locateName(passage.text, name);
    if (!found) return null;
    const before = passage.text.slice(0, found.offset);
    const after = passage.text.slice(found.offset + found.text.length);
    if (wordEnds.test(before) || wordStarts.test(after)) return null;
    return { ...found, passage: passage.id };
  };
  for (const { name, aliases, kind, what } of answer.entries) {
    const key = nameKey(name);
    if (entries.has(key) || kind.trim().toLowerCase() === 'none') continue;
    const at = locate(name);
    if (!at) continue;
    const located = new Map<string, PassageSpan>();
    for (const alias of aliases) {
      const span = locate(alias);
      if (span) located.set(alias, span);
    }
    const groundedAliases = [...located.keys()];
    located.set(name, at);
    entries.set(key, { name, kind: entryKind(kind), what, aliases: groundedAliases, at: Object.fromEntries(located) });
  }
  const claims = new Map<string, number>();
  for (const { aliases } of entries.values()) {
    for (const key of new Set(aliases.map(nameKey))) claims.set(key, (claims.get(key) ?? 0) + 1);
  }
  return {
    passage: passage.id,
    chapter: passage.chapter,
    part: passage.part,
    narrator: null,
    entries: [...entries.values()].map((entry) => {
      const aliases = entry.aliases.filter((alias) => !entries.has(nameKey(alias)) && claims.get(nameKey(alias)) === 1);
      const at = Object.fromEntries([entry.name, ...aliases].map((name) => [name, entry.at[name]] as const));
      return { ...entry, aliases, at };
    }),
  };
}

export function passageReadStep(): AiStep<StoryGuideSubject> {
  const step = namesAiStep();
  function request(ctx: AiRunContext<StoryGuideSubject>, id: string) {
    const book = { title: ctx.subject.title, authors: ctx.subject.authors };
    const lexicon = storyLexicon(ctx.subject.text.language);
    const text = plusTextResult(ctx);
    const passage = passageById(text, id);
    const nonfiction = text.mode === 'nonfiction';
    return { book, lexicon, passage, nonfiction, hints: text.termHints?.[id] ?? [] };
  }

  function promptFor(input: ReturnType<typeof request>, part: string) {
    const { book, lexicon, passage, nonfiction, hints } = input;
    if (nonfiction) return nonfictionNamesRequest(book, { ...passage, text: part }, hints);
    const base = namesRequest(book, part, lexicon);
    const upstreamRules = TIES_SYSTEM.slice(TIES_SYSTEM.indexOf('Use only these types'), TIES_SYSTEM.indexOf('Answer with JSON only'));
    const tieRules = upstreamRules.replace('Rules:\n', FICTION_PLUS_TYPE_LINES + 'Rules:\n') + FICTION_RELATION_RULES;
    return {
      ...base,
      system:
        base.system +
        '\n\n' +
        tieRules +
        '\nFamily tie types require blood, marriage or adoption stated by the text (betrothed_to requires an explicit engagement). For every family relation, include "literal":true only if the quote states that literal relationship. Affectionate or figurative family words used to address or describe wards, pupils or crew do not establish kinship. Use teaches or works_for only when the text also states that role. Use member_of when the passage identifies a being as one of a named set, including gods, spirits and other nonhuman members. Invented example: "Mira, one of the Seven Winds" gives Mira member_of Seven Winds.' +
        '\nA place may use up to 22 words for what, which must stand alone: say what and where it is and why it matters, naming the people involved when the passage identifies them.' +
        '\nFor a and b use the names or aliases from your own entries, exactly as written there. ' +
        'Use the name when the text identifies the narrator as a person. Prefer the name used by people in the story for the narrator entry. Return narratorQuote, the first verbatim sentence that identifies I by the narrator name in this passage, or null. Return narratorSelfName only for a private name the narrator gives themself, grounded as a name or alias in the narrator entry, otherwise null.',
      user: base.user + '\nAdd "relations": [{"a":"...", "type":"...", "b":"...", "quote":"..."}] to that same JSON object.',
      maxOutputTokens: PLUS_NAMES_ANSWER_TOKENS,
    };
  }
  return {
    ...step,
    version: step.version + 9,
    fingerprint(ctx, { id }) {
      const input = request(ctx, id);
      const prompt = promptFor(input, input.passage.text);
      return hashOf('passage-read', prompt.system, prompt.user);
    },
    async run(ctx, { id }): Promise<PassageRead> {
      const input = request(ctx, id);
      const { book, nonfiction, lexicon, passage } = input;
      const answers = await splitWhileTooLong(passage.text, (part) =>
        askForJson(ctx, promptFor(input, part), (answer) => {
          const names = readNamesAnswer(answer);
          const relations = nonfiction ? [] : readTiesAnswer(answer);
          if (!names || !relations) return null;
          return {
            ...names,
            relations,
            narratorQuote: typeof answer.narratorQuote === 'string' ? answer.narratorQuote.trim() : '',
            narratorSelfName: typeof answer.narratorSelfName === 'string' ? answer.narratorSelfName.trim() : '',
          };
        }),
      );
      const names = {
        entries: answers.flatMap((answer) => answer.entries),
        narrator: answers.find((answer) => answer.narrator)?.narrator ?? null,
      };
      if (nonfiction) return { ...checkNonfictionNames(names, passage), relations: [] };
      const checked = checkNames(names, passage, book, lexicon);
      const entry = checked.entries.find(({ name }) => name === checked.narrator);
      const quote = answers.find((answer) => answer.narratorQuote)?.narratorQuote;
      const offset = quote && quote.length <= 1200 ? passage.text.indexOf(quote) : -1;
      const namedInQuote = entry && quote && offset >= 0 ? locateName(quote, entry.name) : null;
      const narratorAt = namedInQuote && { passage: id, text: namedInQuote.text, offset: offset + namedInQuote.offset };
      const selfName = nameKey(answers.find((answer) => answer.narratorSelfName)?.narratorSelfName ?? '');
      const narratorSelfName = selfName && entry ? [entry.name, ...entry.aliases].find((name) => nameKey(name) === selfName) : undefined;
      return {
        ...checked,
        ...(narratorAt && { narratorAt }),
        ...(narratorSelfName && { narratorSelfName }),
        relations: answers.flatMap((answer) => answer.relations),
        literalRelations: true,
      };
    },
  };
}

/** Each fiction passage's checked relations. Nonfiction links come from their own step, so a nonfiction read's relations are left out. */
export function placePassageTies(ctx: AiRunContext<StoryGuideSubject>): Map<string, PlusTiesResult> {
  const results = new Map<string, PlusTiesResult>();
  if (plusTextResult(ctx).mode === 'nonfiction') return results;
  const { passages } = textResult(ctx);
  const reads = ctx.results('names');
  const names = filterJunkNames(orderedNamesResults(ctx), false);
  const merge = mergeResult(ctx) as PlusMergeResult;
  for (const id of merge.misreadNarrators ?? []) {
    const original = names.get(id);
    if (original) names.set(id, splitMisreadNarrator(original));
  }
  const lexicon = storyLexicon(ctx.subject.text.language);
  const review = reviewResult(ctx) as PlusNarratorReview;
  const ledger = review.narration;
  const castOf = new Map(review.cast.flatMap(({ id, members }) => members.map((member) => [member, id] as const)));
  const decisions = new Map(ledger?.decisions.map(({ passage, entity }) => [passage, entity]));
  const originalFills = ledger ? undefined : narratorFill(passages, names, merge, review, lexicon);
  const fills = new Map<number, { name: string; names: string[]; entity: number }>();
  for (const entity of new Set(decisions.values())) {
    if (entity === undefined) continue;
    const { name, names } = merge.entities[entity];
    fills.set(entity, { name, names: [name, ...names.map(({ text }) => text)], entity });
  }
  for (const passage of passages) {
    const own = names.get(passage.id);
    if (!own) continue;
    const placement = merge.placement[passage.id] ?? {};
    const entries = own.entries.filter(({ name }) => Object.hasOwn(placement, nameKey(name)));
    const id = decisions.get(passage.id);
    const fill = id === undefined ? originalFills?.get(passage.id) : fills.get(id);
    const cast = tiesCast({ ...own, entries, narrator: ledger && !fill ? null : own.narrator }, passage.text, fill, lexicon);
    const read = reads.get(passage.id) as PassageRead | undefined;
    const relations = read?.relations ?? [];
    const ties = checkPlusTies(read?.literalRelations ? literalPassageRelations(relations) : relations, passage, cast, placement, castOf);
    results.set(passage.id, ties);
  }
  return results;
}
