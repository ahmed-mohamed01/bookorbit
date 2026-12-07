import type { AiStepRequest } from '../../../ai-jobs/ai-feature';
import { cardFields } from './card-fields';
import type { CardRow, CardState, DatedCardText } from './card-state';

export const WORLD_DESCRIPTION_WORDS = 110;
const REFRESH_FACT_COUNT = 3;
// A skill's current level or upgrade count is progress, not what the skill is, so it stays out of the description.
const PROGRESS = /\b(?:level|lvl|rank|tier)\s*(?:\d+|[ivx]+|one|two|three|four|five|six|seven|eight|nine|ten)\b|(?<![\p{L}\p{N}])\+\d+|\([IVX]+\)/iu;
const PROGRESS_NAME = /\b(?:level|rank|tier)s?\b/iu;

export const WORLD_DESCRIPTION_SYSTEM = `Write the "What it is" description of an entry in a reader's companion guide to a novel. The entry is a place, group, object, idea or event, never a person. Return one to four sentences totalling at most ${WORLD_DESCRIPTION_WORDS} words.
Describe the kind of thing it is and how it works in general, as a reference entry would, not its current state. Say what it is first, then how it works, what it is for or why it matters, as far as the facts show. Choose the few details that say the most and belong together; leave the rest out. The reader sees the fact lists below the description, so do not walk through them item by item. When the facts are few, write one short sentence rather than padding it out.
Write plain, flowing sentences that read well aloud. Give each sentence one main idea. Never stack details into a list. Open with the entry's name, with "The" where English needs it.
Name a person or group only when a fact or the line names them, and never guess or hedge about who uses it. Never narrate actions or say what anyone or anything does, did, chose, bought or plans on a particular occasion. Never mention chapters, levels, ranks, upgrade counts or caps such as +5, prices or passing states. The scenes field holds lines from the current chapter that mention the entry; use them only to judge what it is and which facts matter most. Every detail you write must come from the line or the facts: never take an event, an action, a number or any new detail from the scenes. The draft field, when present, is a first wording written from the same facts; it can hold details the fact lists leave out, so keep what it says about what the entry is and rewrite it to these rules. Use only the given line, facts and draft, in their language. If there is too little to say what it is, send an empty description.
Return only JSON as {"description":"..."}.

Invented entry: Tidemarking. Line: a river magic of the Saltmere pilots. How it works: only works when the tide turns; read from the colour of the foam; Maren is learning it this winter.
{"description":"Tidemarking is the river magic the Saltmere pilots use to read the water. It is read from the colour of the foam, and it only works at the turn of the tide."}`;

export const CARRIED_DESCRIPTION_RULE = `Use previousDescription as the starting point: keep what is still true and add what the given facts change. Stay within ${WORLD_DESCRIPTION_WORDS} words.`;

function withoutProgress(line: string | undefined, progress: (text: string) => boolean): string | undefined {
  if (!line || !progress(line)) return line;
  const kept = line
    .split(/[,;]\s*/u)
    .filter((part) => !progress(part))
    .join(', ')
    .replace(/[\s,.]+$/u, '');
  return kept || undefined;
}

export function progressCheck(row: Pick<CardRow, 'name'>): (text: string) => boolean {
  return (text) => !PROGRESS_NAME.test(row.name) && PROGRESS.test(text);
}

export function hasWorldDescription(row: Pick<CardRow, 'kind' | 'tier' | 'guise'>): boolean {
  return row.kind !== 'character' && row.tier === 'full' && !row.guise;
}

/**
 * `draft` is the intro the world-card answer sent this unit, which the description replaces; facts it
 * states were left out of the lists, so it goes along as input. `carried` is the intro before this unit.
 */
export function worldDescriptionRequest(
  row: CardRow,
  card: CardState,
  draft: string | undefined,
  scenes: readonly string[],
  series = false,
  carried: DatedCardText | undefined = card.texts.intro,
): AiStepRequest | undefined {
  if (!hasWorldDescription(row) || (row.timelineRoleRequired && !card.texts.role)) return undefined;
  const { lists, texts } = cardFields(row.kind, row.tier);
  const progress = progressCheck(row);
  const line = withoutProgress(card.texts.line?.text, progress);
  const live = (id: string) => (card.lists[id] ?? []).filter(({ until, text }) => until === undefined && !progress(text)).map(({ text }) => text);
  const facts = Object.fromEntries(lists.flatMap(({ id, label }) => (live(id).length ? [[label, live(id)]] : [])));
  if (!line && !Object.keys(facts).length) return undefined;
  const intro = card.texts.intro;
  if (intro && draft === undefined) {
    const changes = Object.values(card.lists)
      .flat()
      .filter(({ text }) => !progress(text))
      .reduce((count, { from, until }) => count + Number(from > intro.from) + Number(until !== undefined && until > intro.from), 0);
    if (changes < REFRESH_FACT_COUNT) return undefined;
  }
  const extras = Object.fromEntries(
    texts.slice(2).flatMap(({ id, label }) => (id !== 'role' && card.texts[id]?.text ? [[label, card.texts[id].text]] : [])),
  );
  const previousDescription = series && carried?.origin ? carried.text : undefined;
  return {
    system: previousDescription ? `${WORLD_DESCRIPTION_SYSTEM}\n\n${CARRIED_DESCRIPTION_RULE}` : WORLD_DESCRIPTION_SYSTEM,
    user: JSON.stringify({
      name: row.name,
      kind: row.kind,
      ...(line && { line }),
      ...(previousDescription && { previousDescription }),
      ...(draft && { draft }),
      ...facts,
      ...extras,
      ...(scenes.length && { scenes }),
    }),
    schema: { type: 'object', properties: { description: { type: 'string' } }, required: ['description'], additionalProperties: false },
    maxOutputTokens: 600,
    effort: 'minimal',
  };
}
