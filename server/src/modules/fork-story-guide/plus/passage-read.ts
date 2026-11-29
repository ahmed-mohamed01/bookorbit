import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { AiRunContext, AiStep } from '../../ai-jobs/ai-feature';
import { askForJson } from '../../story-guides/pipeline/json-reply';
import { locateName, nameKey, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { checkNames, entryKind, namesAiStep, namesRequest, readNamesAnswer, type NamesAnswer } from '../../story-guides/pipeline/names-step';
import { mergeResult, namesResults, passageById, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { PassageSpan, StoryNameEntry, StoryNamesResult, StoryTiesResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';
import { checkTies, narratorFill, readTiesAnswer, TIES_MAX_OUTPUT_TOKENS, TIES_SYSTEM, tiesCast } from '../../story-guides/pipeline/ties-step';
import { nonfictionNamesRequest } from './nonfiction-prompts';
import { plusTextResult } from './plus-mode';
import { filterJunkNames } from './junk-names';

interface PassageRead extends StoryNamesResult {
  relations: unknown[];
  literalRelations?: true;
}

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
    const base = nonfiction ? nonfictionNamesRequest(book, passage, text.termHints?.[id] ?? []) : namesRequest(book, passage.text, lexicon);
    const tieRules = TIES_SYSTEM.slice(TIES_SYSTEM.indexOf('Use only these types'), TIES_SYSTEM.indexOf('Answer with JSON only'));
    return {
      book,
      nonfiction,
      lexicon,
      passage,
      prompt: {
        ...base,
        system:
          base.system +
          '\n\n' +
          tieRules +
          '\nFamily tie types require blood, marriage or adoption stated by the text (betrothed_to requires an explicit engagement). For every family relation, include "literal":true only if the quote states that literal relationship. Affectionate or figurative family words used to address or describe wards, pupils or crew do not establish kinship. Use teaches or works_for only when the text also states that role. Use member_of when the passage identifies a being as one of a named set, including gods, spirits and other nonhuman members. Invented example: "Mira, one of the Seven Winds" gives Mira member_of Seven Winds.' +
          (nonfiction
            ? ''
            : '\nA place may use up to 22 words for what, which must stand alone: say what and where it is and why it matters, naming the people involved when the passage identifies them.') +
          '\nFor a and b use the names or aliases from your own entries, exactly as written there. ' +
          (nonfiction
            ? 'Use relations only when the passage states them as facts.'
            : 'Use the name when the text identifies the narrator as a person.'),
        user:
          base.user +
          '\nAdd "relations": [{"a":"...", "type":"...", "b":"...", "quote":"..."}] to that same JSON object. Use an empty relations list when there are no ties.',
        maxOutputTokens: base.maxOutputTokens + TIES_MAX_OUTPUT_TOKENS,
      },
    };
  }
  return {
    ...step,
    version: step.version + 6,
    fingerprint(ctx, { id }) {
      const { prompt } = request(ctx, id);
      return hashOf('passage-read', prompt.system, prompt.user);
    },
    async run(ctx, { id }): Promise<PassageRead> {
      const { book, nonfiction, lexicon, passage, prompt } = request(ctx, id);
      return await askForJson(ctx, prompt, (answer) => {
        const names = readNamesAnswer(answer);
        const relations = readTiesAnswer(answer);
        if (!names || !relations) return null;
        if (nonfiction) {
          return {
            ...checkNonfictionNames(names, passage),
            relations,
            literalRelations: true,
          };
        }
        return { ...checkNames(names, passage, book, lexicon), relations, literalRelations: true };
      });
    },
  };
}

export function placePassageTies(ctx: AiRunContext<StoryGuideSubject>): Map<string, StoryTiesResult> {
  const { passages } = textResult(ctx);
  const reads = ctx.results('names');
  const names = filterJunkNames(namesResults(ctx), plusTextResult(ctx).mode === 'nonfiction');
  const merge = mergeResult(ctx);
  const lexicon = storyLexicon(ctx.subject.text.language);
  const fills = narratorFill(passages, names, merge, reviewResult(ctx), lexicon);
  const results = new Map<string, StoryTiesResult>();
  for (const passage of passages) {
    const own = names.get(passage.id);
    if (!own) continue;
    const placement = merge.placement[passage.id] ?? {};
    const entries = own.entries.filter(({ name }) => Object.hasOwn(placement, nameKey(name)));
    const cast = tiesCast({ ...own, entries }, passage.text, fills.get(passage.id), lexicon);
    const read = reads.get(passage.id) as PassageRead | undefined;
    const relations = read?.relations ?? [];
    const ties = checkTies(read?.literalRelations ? literalPassageRelations(relations) : relations, passage, cast, placement);
    results.set(passage.id, ties);
  }
  return results;
}
