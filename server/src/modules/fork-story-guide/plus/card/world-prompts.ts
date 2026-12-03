import { SERIES_ROW_RULES } from '../series/series-prompts';
import type { AiStepRequest } from '../../../ai-jobs/ai-feature';
import { BRIEF_INTRO_WORDS, CARD_FIELDS } from './card-fields';

const example = {
  place:
    'Saltmere stands at the mouth of the Vey. Timeline: set here in main story 3 chapters; mentioned in main story 3 chapters. Its warehouses stand on stilts. The Pilots’ Guild holds the harbour charter. Maren Voss lives there. {"id":21,"line":"port town on the river Vey","intro":"Saltmere is a port town and the home of harbour pilot Maren Voss.","role":"where the main story takes place","where":["at the mouth of the Vey"],"looks":["warehouses on stilts"],"rule":["the Pilots’ Guild governs the harbour under its charter"]}',
  group:
    'Mira and Oren are two of the Seven Winds, gods who steer ships. Timeline: set here in no chapter; mentioned in earlier time "Maren’s childhood" 2 chapters. {"id":27,"intro":"The Seven Winds are gods who steer ships.","role":"part of Maren’s childhood story","members":["Mira","Oren"]}',
  object:
    'The Heron is a narrow ship with two copper masts. It can pass over the shallows at low tide. {"id":33,"intro":"A ship used to reach the salt flats.","looks":["two copper masts"],"does":["crosses the shallows at low tide"]}',
  idea: 'Tidemarking is a way to read the river’s magic. It only works when the tide turns. {"id":34,"intro":"A river magic that the pilots call tidemarking.","works":["only works when the tide turns"]}',
  event:
    'The Reed Revolt challenged the harbour charter. It began at the eastern quay and ended when the queen ceded the marshes. {"id":35,"intro":"A revolt against the harbour charter.","when":["began at the eastern quay"],"outcome":"The queen ceded the marshes."}',
};

const purpose = {
  place: 'start with what and where the place is, naming the people involved when known',
  group:
    'start with the kind of group it is and say who leads it or whom it represents when stated. Add its purpose or base if known. Leave out plot asides',
  object: 'what it is and why it matters',
  idea: 'what it is in this world',
  event: 'what the named event is or was',
};

const facts: Record<string, string> = {
  where: 'region, what it stands on or beside, and its relation to other named places',
  looks: 'landmarks, materials, light, weather and feel for places; physical appearance for objects',
  rule: 'only who rules, owns or governs the place and how they exercise that authority. Leave it out when that is unclear. Omit outside dealings, proposed actions and facts that do not identify its governing authority',
  members:
    'names of explicitly identified members, including named beings in a set such as a pantheon. Use "Name" or "Name: role" if their role is stated. Use "Name: dead" or "Name: left" when that changes. Include members even when no membership tie is shown in the current card',
  ways: 'customs, rules, methods, beliefs and what marks a member',
  does: 'properties, powers, rules of use and limits',
  works:
    'rules, limits, costs and who can use the idea itself. Leave out facts about surrounding places, groups or customs unless the evidence directly explains how this idea works',
  when: 'when and where the named event happened',
};

export const WORLD_FAMILIES = [['place'], ['group'], ['object', 'idea', 'event']] as const;
export const WORLD_ROWS_PER_REQUEST = 30;
type WorldKind = (typeof WORLD_FAMILIES)[number][number];

function worldSchema(family: readonly WorldKind[]) {
  const string = { type: 'string' };
  const strings = { type: 'array', items: string };
  const properties = Object.fromEntries(
    family.flatMap((kind) => [...CARD_FIELDS[kind].texts.map(({ id }) => [id, string]), ...CARD_FIELDS[kind].lists.map(({ id }) => [id, strings])]),
  );
  const row = {
    type: 'object',
    properties: { id: { type: 'integer' }, ...properties, gone: strings, reinforces: strings },
    required: ['id'],
    additionalProperties: false,
  };
  return { type: 'object', properties: { cards: { type: 'array', items: row } }, required: ['cards'], additionalProperties: false };
}

export function worldPrompt(family: readonly WorldKind[], user: string, earlier: boolean, series = false): AiStepRequest {
  const fields = family.map((kind) => {
    const { texts, lists } = CARD_FIELDS[kind];
    const rules = [
      `- line: what the entry is, at most ${texts[0].words} words.`,
      `- intro: ${purpose[kind]}, at most ${texts[1].words} words.`,
      ...lists.map(
        ({ id, words, cap, rule }) =>
          `- ${id}: ${facts[id]}. At most ${rule === 'keyed' ? `At most ${words} words per fact.` : `At most ${cap} facts of ${words} words each.`}`,
      ),
      ...texts
        .slice(2)
        .map(({ id, words, label }) =>
          id === 'role'
            ? `- role: one short clause on the entry’s place in the story timeline. At most ${words} words.`
            : `- ${id}: ${label}. At most ${words} words.`,
        ),
    ];
    return [`Kind: ${kind}`, ...rules].join('\n');
  });
  return {
    system: [
      `You keep reference cards for entries in a novel. A reader who has read this chapter part opens a card to recall what an entry is. Each row gives its ID, kind, size, current card and evidence. A line starting "note:" is another reader's one-line gloss of a mention and can be wrong. A block starting "text:" is the book's own words around the mention. Trust the text over the note. When a sentence can be read in more than one way, write only what holds under every reading.
Send only what these sentences add or change. Most entries need nothing. An intro is one or two sentences.`,
      ...fields,
      series && SERIES_ROW_RULES,
      series &&
        'A carried line or intro records what this entry is across the series. Keep its lasting identity. Send a new line or intro only to add a lasting fact, when this book shows a permanent change, or to correct a fact the evidence shows was never true. Keep the parts that are still true.',
      family.includes('place') &&
        'Give each new place a line, and an intro when the row has a full or brief card and the evidence supports it. Every place line and intro must stand alone, including for brief and line-only cards. A line is a noun phrase that says what kind of place it is (harbour, inn, island, mill); it never starts with an action such as arriving or leaving. Identify what and where the place is, naming people involved when the evidence names them. Before answering, reread each place line and intro as an isolated search result. Resolve any reference that needs surrounding text by naming the place, people or destination it refers to. Use every element the evidence supports.',
      "A line and intro say what this entry is. They may name other entries to place it (where it lies, who rules it, who its people are), but they never say what another entry is or does: that belongs on the other entry's card. When the evidence gives only the entry's link to something else, state that link in its plainest true form and stop.",
      family.some((kind) => kind === 'place' || kind === 'group') &&
        'Return a separate role for every full or brief place when the row says Role required, and for groups when the row says Role required. Read the Timeline note. "Set here" counts chapters whose action takes place there; "mentioned" counts chapters that only name it. Only a place set in main-story chapters is where the main story takes place. A place mentioned often but set only in earlier chapters is the setting of those flashbacks, and a place set nowhere is described by how the story uses it. Use a short clause that follows a description after a comma, such as "where the main story takes place", "setting of the flashbacks about Maren’s childhood" or "a stop on Maren’s southbound journey". Name an earlier or later time by what it covers (Maren’s childhood), never by an internal label. Mention both main and flashback roles if both matter. The counts are context only. When the timeline role changes, return role again even without new sightings. Use past tense for settings known only from earlier times. Keep the timeline clause out of the intro itself. Omit role for a line-only place or a group that spans several times.',
      family.some((kind) => kind === 'place' || kind === 'group') &&
        'Leave out numbers that change during the story, including counts, scores, votes and prices. Those belong in events.',
      `Send whole texts for line, intro, inStory and outcome only to add a lasting fact, keeping the current facts, or when the evidence makes part of a text untrue. The current texts were written from earlier mentions and can be wrong: when the evidence shows a statement in one was never true, send the text again without it. For holder, say who made or currently has the object. For a brief card send line and a one-sentence intro of at most ${BRIEF_INTRO_WORDS} words, plus role when requested and members for groups.
Send only new facts that the card does not already hold in any field. Write facts without tags. Use the listed tags only in gone when a fact stops being true, including a change of power in a place. Sending a member with the same name replaces their detail. When a row joins another identity, preserve lasting facts from both.
Leave out visits, scenes and momentary detail. A character’s claim is not a fact unless the telling confirms it. Never say that someone left, quit, lost or no longer holds a membership, post or tie unless the evidence states it. Never write the words strand, earlier strand or later strand in any text; say flashbacks or name the time instead. The role clause is the only place for the timeline, so never repeat it in line or intro. Leave out fields the sentences give nothing for. Use only the evidence and the cards. Never use knowledge of the book, series or adaptations. Do not guess, hedge or quote the book. Never name anyone the sentences and cards have not named. Write in the language of the evidence.`,
      "A row marked check opening shows no line or intro: what was written at its first mentions is being checked against everything read so far, and its evidence also lists the earlier mentions. Write the line and intro again as you would for a new entry, from the text blocks and the card's facts. If they do not show what the entry is, send nothing for the row and the old texts stay.",
      earlier
        ? 'This chapter is set before the main story. Write descriptions and facts from it in the past tense. For a card already seen in the main story, keep its present identity and facts, and describe earlier material in the past tense.'
        : 'Write main-story facts and descriptions in the present tense. If you retain any facts from an earlier time, keep those in the past tense.',
      'Invented examples.',
      family.some((kind) => kind === 'place' || kind === 'group' || kind === 'idea') &&
        'An unclear sentence. text: "ships crewed by exiles from Orrow like the Heron are barred from the harbour". This may mean the Heron is such a ship or is only compared to one, so Orrow\'s card says nothing about the Heron. {"id":40,"line":"homeland of exiles who crew ships","intro":"Orrow is the land that the exiles crewing some ships come from."}',
      ...family.map((kind) => example[kind]),
      'Answer with JSON only as {"cards":[{"id":21,"line":"..."}]}, using only the keys that change and the IDs given.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    user,
    ...(series && { schema: worldSchema(family) }),
    maxOutputTokens: 6000,
    effort: 'medium',
  };
}
