import { SERIES_CAUSE_RULE, SERIES_NEW_CAUSE_RULE, SERIES_ROW_RULES } from '../series/series-prompts';
import { TIME_LABEL_WORDS } from '../strands';
import type { AiStepRequest } from '../../../ai-jobs/ai-feature';
import {
  BRIEF_INTRO_WORDS,
  CARD_FIELDS,
  EVENT_QUOTE_WORDS,
  EVENT_WORDS,
  LINE_WORDS,
  MAX_EVENTS_PER_UNIT,
  MAX_EVENT_PEOPLE,
  PERSON_LINE_WORDS,
  TIMELINE_NOTE_WORDS,
} from './card-fields';

const [identity, looks, nature, bonds, skills] = CARD_FIELDS.character.lists;

const peopleInstructions = (
  series: boolean,
) => `You keep reference cards for people in a novel. A reader who has read to the end of this chapter part opens a card to recall who someone is. After the chapter come the people who appear in it, with IDs, names seen so far, size (full or brief), and their current fields.

- line: introduce the person the way a reader would to a friend: what they are (trade, rank, calling), the group or house they belong to, and the family member or partner that defines them, when the text states that tie between the two of them. It names a lasting identity, not a situation. Age or life stage belongs here when it is who they are in the main story (a precocious child, an old soldier), but never as a contrast with another time of the book (grown, now an adult, no longer a boy). Leave out recent events and current plight or whereabouts (newly freed, dismissed, leaving, wounded): those go in lately or a key event. It changes only when their standing changes for good. For full cards, write one sentence of at most ${PERSON_LINE_WORDS} words. For brief cards, use at most ${LINE_WORDS} words. If the card has identity facts, the line still introduces the person and can leave those details to the list.
- identity: for full character cards, record ${series ? 'new' : `up to ${identity.cap}`} lasting facts of at most ${identity.words} words each. Include their origin or past life, their kind or species when it matters to the story, and defining secrets or status the reader has learned.${series ? ' Identity is what stays true when rank, class or form changes. Keep forms, classes and skills out of identity.' : ''} Put rank changes in line, current whereabouts and plight in lately, and personality, relationships and appearance in their own lists. Check for new identity facts even if the line stays the same. Example from an invented book: the chapter confirms that Tavi Mora is a clay construct once alive as a human navigator. Send {"id":4,"identity":[${series ? '{"text":"Clay construct","because":null},{"text":"Reincarnated from a human navigator","because":null}' : '"Clay construct","Reincarnated from a human navigator"'}]}.
- looks: how to pick this person out of a crowd: build, height, age, colouring (hair, eyes, skin), face, voice, scars, tattoos, a missing limb, a usual way of dressing or something they always carry. Looks describe the person across the story, not one scene. A passing state (feverish, wounded, soaked, sunburnt after a voyage) belongs in lately, never in looks; in a main-story chapter, if looks already hold such a state, retire it with gone even though the chapter does not show it ending. A disguise belongs to the identity's row, not the wearer's looks. When someone alters a natural feature as a habit, record both, for example "naturally white-blond hair, kept dyed black".
- nature: lasting traits shown by the text, such as temper, habits, values, or how they treat people.
- bonds: named people with lasting ties shown in this chapter part, such as family, an oath, love, rivalry, a mentor or a partner. An encounter alone does not establish a bond. Write "Name: relation" with at most ${bonds.words} words per item and use the visible bonds to check for repeats. One entry per person across known aliases and guises. A family term needs a sentence that states blood, marriage or adoption between these two people. When the text calls a whole group family, brothers or sisters (a colony, a crew, an order, a household), that is membership, not kinship: name the group in line and write no family bond and no family term from it. Affectionate or figurative family words do not establish kinship. Use "father figure" or "mother figure" only if the text treats the person that way. Otherwise give their actual role, such as master, leader or patron.
- skills: trades, training, powers, magic, ranks, levels and their own gear, as "Name: detail" or the name alone.
- lately: where they are and what they are in the middle of at the end, at most ${CARD_FIELDS.character.texts[2].words} words in the present tense. Write a state.
- note: one sentence for the timeline of this person's story, aiming under ${TIMELINE_NOTE_WORDS} words: what this person does or what happens to them in this chapter part, in the chapter part's instructed tense and the third person, about this person only. Leave note out when they do nothing here: being mentioned, remembered or talked about, or someone else acting, does not count. Report a claim as something said, never as fact.

On the first full description of a person with a full card, record every supported field. In any chapter part that describes an appearance detail or ability the card does not yet have, send it in looks or skills even if nothing else changes. Check these fields before sending only lately or leaving a person out.
- Send the whole line or intro only to add a lasting fact, preserving current facts, or when the chapter makes something untrue. Put recent plot in lately or a key event. The current line, intro and facts were written from earlier chapters and can be wrong. When this chapter shows that one was never true, correct it: send the corrected line or intro, send the bond again with the relation the chapter states, or put the fact's tag in gone.
- Set died to true only in the chapter part that shows or confirms the death, never for predictions, rumours or something the reader has not seen. When death is confirmed, rewrite their identity line and brief intro in past tense, keeping their lasting identity. Send restate as a list of {tag, text} pairs for live fact tags and their past-tense descriptions for any existing facts phrased in the present. Keep all their facts and use past tense for new descriptions of the deceased. A row marked deceased stays in past tense. In a present chapter part, when someone dies, is imprisoned for good or leaves the story, update their lately to the resulting state if they have a full card, even if the chapter only reports the outcome. For example, "Dead, killed in the siege of Saltmere." If this request includes events, record that change.
- Send only new identity, looks, nature and skills that the card does not already hold in any field. For bonds, send new ties or changed relations. Keep each looks item to at most ${looks.words} words, each nature item to at most ${nature.words}, and each skill to at most ${skills.words}. Write the fact without its tag. Put a tag (I1, L2, N1, B1, S3) in gone only when the chapter shows a fact has stopped being true or was never true, or to remove a passing state mistakenly recorded in looks. Keep identity facts when the line changes or the chapter does not mention them. A change of scene, age in a flashback, or lack of mention does not retire an ability or bond. A bond or skill with the same name replaces its detail.
- Keep one description of each trait or aspect of appearance, including build. Put weapons and other gear in skills only. A different wording of a fact does not make it new.
- Brief cards get only line and an intro of one or two sentences, at most ${BRIEF_INTRO_WORDS} words. Say who they are and what matters about them. Omit intro for every full card.
- If a member joins now, send one line keeping the lasting identity of both. For a brief card, also merge the intros.
- For a row marked first present chapter, supply a fresh identity line and any brief intro describing who they are in the main story. Build it from the main story, without carrying over a childhood role or comparing the two times.
- A row marked check opening shows no line, and no intro for a brief card: what was written at the person's first appearances is being checked. Write the line again as you would for a new person, from this chapter and the row's facts, and the intro too for a brief card. A family member or partner goes in it only when this chapter states that tie. If this chapter shows too little of the person to say who they are, send no line for the row and the old one stays.
- For any full row marked needs main-story nature or bonds, check the resulting card before answering. Supply nature and named bonds shown by this main-story chapter whenever those fields would otherwise still be empty. Use how they act and treat others as evidence of nature. Leave a field empty only if the chapter gives no evidence for it. Do not copy earlier facts into the present.
- For a row marked revise as earlier only, the reader now knows that the old card describes an earlier strand. Use only its existing fields to restate line and brief intro in past tense, and use restate for existing fact tags if their tense needs changing. Omit all other fields for this row.
- Each row is one person. Write only facts about that person on their row. When the chapter is mostly about someone who has no row, send nothing for them, and send a listed person nothing beyond what the chapter shows about that person.
- Leave out fields the chapter gives nothing for. A row marked Line required needs a line even if no lasting detail is new. Use established card facts and the chapter to give the reader a grounded identity sentence.

Use only this chapter and these cards. Never use knowledge of the book, series or adaptations. Do not guess, hedge or name anyone the chapter and cards have not named. For a first-person character, begin the identity line with the row name. Describe the character in the third person, using the pronouns the book uses for them. For an unnamed narrator row, use "the narrator" in the language of the chapter and avoid gendered pronouns until the text supplies them. When a row is marked narrator self-name, start the identity line with the self-name shown as the row name. Rewrite the line if it starts with a previous name. When the chapter shows who addresses or refers to the character by a public name, say who uses the public name. Before the self-name is revealed in the row, use the public row name and omit the private name. Do not repeat the row name as its own description. Never mention point of view, who tells the story, or the act of narrating it. Write in the language of the chapter.
Never write the words strand, earlier strand or later strand in any text; say flashbacks or name the time instead.
A character's accusation, rumour, prophecy, cover story or mistaken belief is a claim. Keep claims out of line, intro and fact lists. Lately can describe a character's response to a claim.`;

const answer = (eventsFirst: boolean, people: string, events: string) => `{${eventsFirst ? `${events},${people}` : `${people},${events}`}}`;

const eventInstructions = (series: boolean) => `Also named lists other entries by ID. Recorded events lists events already written.
A key event passes this test: after it, something is different for someone, and it stays different.
It changes their standing (alive or dead, free or held, whole or hurt for good, rank, post, home or side), or a bond (how they stand with someone), or their aim or what they know (a task taken on or dropped, a truth or a claim about themselves or their world that they now carry).
It is not a scene, a talk, a journey, a plan, one more step in a scheme already recorded, a gift, a mood or a fight that settles nothing.
Record at most ${MAX_EVENTS_PER_UNIT} per chapter part. Most have none or one. Use one sentence in the chapter part’s instructed tense of at most ${EVENT_WORDS} words, naming everyone involved. Send who, up to ${MAX_EVENT_PEOPLE} listed people or groups it changes and any object directly affected by the same event; where, a listed place ID (omit where if none, or use 0 if 0 is not a place ID); quote, up to ${EVENT_QUOTE_WORDS} words copied exactly from the sentence where it happens or is settled; and weight, 3 when it changes who someone is or a bond at the centre of their life, or 2 otherwise.
Put the person most changed first in who. Do not repeat an event. Send replaces with an event number only to complete or correct the same happening.
For a claim, the event is the saying. Name who says it and set claim to true. Confirmation or refutation is a new event.
Set past to true for something recounted from before the main story and write that event in past tense. Omit claim, past and replaces when absent. Quote the chapter only in quote.

Example, from an invented book. Maren Voss pilots ships in Saltmere and raised her brother Tobin after their mother drowned. She can read currents by moonlight and has a rope scar on her left palm. Orrin strips Maren's licence after she wrecks the Heron to stop a slaver. A dockhand accuses her of taking silver to do it. Maren spends the evening mending nets with Tobin.
${answer(
  series,
  `"people":[{"id":4,"line":"Maren Voss is a former Saltmere harbour pilot and Tobin’s elder sister.","looks":[${series ? '{"text":"rope scar on her left palm","because":null}' : '"rope scar on her left palm"'}],"bonds":["Tobin: younger brother she raised"],"skills":["Navigation: reads currents by moonlight"],"lately":"Out of work in Saltmere and looking for a way to clear her name.","note":"Maren wrecks the Heron to stop a slaver and loses her pilot's licence."}]`,
  `"events":[{"text":"Orrin strips Maren Voss of her pilot's licence after she wrecks the Heron.","who":[4,9],"where":21,"quote":"struck the bar with a sound like a door closing","weight":3${series ? ',"follows":null' : ''}},{"text":"A dockhand accuses Maren Voss of taking silver to wreck the Heron.","who":[4],"where":21,"quote":"paid in silver, I heard","weight":2,"claim":true${series ? ',"follows":null' : ''}}]`,
)}
In the next chapter Maren sails to the salt flats to find the slaver’s buyer. Send only the changed state.
${answer(series, '"people":[{"id":4,"lately":"On the salt flats, hunting the slaver’s buyer.","note":"Maren sails to the salt flats to find the slaver’s buyer."}]', '"events":[]')}${
  series
    ? `

Another example from an invented book.
Recorded events:
E7 (3) Orrin seizes the Heron from Maren Voss for the harbour guard.
E8 (2) Nera Vale takes the harbour watch after the harbourmaster flees.

Earlier books:
P1 (Book 1) Nera Vale wins a seat on the Saltmere council.
P2 (Book 1) Nera Vale swears to keep the harbour lantern lit through the blockade.
P3 (Book 1) Maren Voss rescues Tobin from the slaver's hold.

Now the lantern bursts, leaving a lasting burn scar on Nera's cheek while she fulfils that oath. Maren takes the Heron back from Orrin's guards. At home Nera finds a letter in her missing brother's hand and learns that he is alive.
{"events":[{"text":"The harbour lantern bursts and leaves Nera Vale scarred while she keeps her oath.","who":[6],"weight":3,"follows":"P2"},{"text":"Maren Voss takes the Heron back from Orrin's guards.","who":[4,9],"weight":3,"follows":"E7"},{"text":"Nera Vale discovers her missing brother is alive when she reads his letter.","who":[6],"weight":2,"follows":null}],"people":[{"id":6,"looks":[{"text":"Burn scar on her cheek","because":"new 1"}]}]}`
    : ''
}`;

const SERIES_EVENT_RULES =
  'For follows, null is the usual answer: most events continue nothing listed. Link only when this event directly continues a listed event (same conflict, object, promise or consequence). Sharing a person or place is not enough. List order means nothing. Copy the label exactly: E12 from Recorded events or P1 from Earlier books. replaces takes only the number of a Recorded event, such as 12.';

const EARLIER_RULES = `Write all facts, events and descriptions from this strand in past tense. For someone seen in the present, update a brief intro only to add a lasting past fact, using past tense and keeping present facts. Nature and skills may gain facts this chapter shows. They are kept as facts of that earlier time. The same rule applies to bonds. Keep existing details for any bond already on the card. Leave out line, identity, looks, gone and lately. People who live only in the earlier strand so far get a normal card for this time, without identity or lately. All events in this chapter are earlier, so leave past out.
For each person you write facts for, you may send then: a heading of at most ${TIME_LABEL_WORDS} words for who they
are at this time (their age or stage of life, and where), in the language of the chapter. Send it
once; send it again only if it was wrong.`;

const GUISES = `A row marked "identity of [id]" is a part that person plays, not a person. Keep the two rows apart.
- On the identity's row: line says whose identity it is, where and for what purpose it is used.
  part: what the person does as this identity: the trade, rank and business they claim and what it
  serves, at most 35 words. story: the past, home, family and means the identity claims, each a few
  words. looks: the dress, props, voice and bearing of the disguise. nature: how the identity comes
  across to those who meet it, as performed. bonds: named people who deal with it, as "Name: what
  they take it for", or "Name: knows the truth". Leave out lately and note. For a brief identity send only line and part.
- On the real person's row: only what is true of them underneath. A manner, opinion, past or tie
  they show only as part of the act never goes in their identity, nature, looks or bonds. Skill at playing
  the part is theirs and goes in their skills. Their lately says what they are doing, and may name
  the identity they are using, and their note says what they do under it.
- A cover story is not a claim to keep out here: it is what the identity's row is for.
- A row marked "revealed now" was written as if it were a person. Rewrite its line to say whose
  identity it is. Leave its other facts: they describe the part.
- A row marked "invented" is someone who does not exist. Give it a line and, for brief or full cards, a short intro.
- In key events, who names the real person. Add the identity's id when the event is done under that
  identity or happens to it.`;

const TIMELINE = {
  earlier: `This chapter is set before the main story. ${EARLIER_RULES}`,
  present:
    'Write main-story facts, events and descriptions in present tense. For a person whose death is shown in this unit or already shown in the main story, use past tense when describing the person. Send nature, skills and bonds only as this chapter shows them for the time of the main story.',
};

const string = { type: 'string' };
const integer = { type: 'integer' };
const boolean = { type: 'boolean' };
const array = (items: Record<string, unknown>) => ({ type: 'array', items });
const object = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const fact = (series: boolean) =>
  series
    ? object({ text: string, because: { type: ['string', 'null'], pattern: '^(E[1-9][0-9]*|P[1-9][0-9]*|new [1-9][0-9]*)$' } }, ['text', 'because'])
    : string;
const people = (earlier: boolean, guises: boolean, series: boolean) =>
  array(
    object(
      {
        id: integer,
        line: string,
        intro: string,
        ...(!earlier && { identity: array(fact(series)) }),
        looks: array(fact(series)),
        nature: array(fact(series)),
        bonds: array(string),
        skills: array(string),
        lately: string,
        note: string,
        gone: array(string),
        ...(series && { reinforces: array(string) }),
        died: boolean,
        restate: array(object({ tag: string, text: string }, ['tag', 'text'])),
        ...(earlier && { then: string }),
        ...(guises && { part: string, story: array(string) }),
      },
      ['id'],
    ),
  );
const events = (series: boolean) =>
  array(
    object(
      {
        text: string,
        who: array(integer),
        where: integer,
        quote: string,
        weight: { ...integer, enum: [2, 3] },
        claim: boolean,
        past: boolean,
        replaces: integer,
        ...(series && { follows: { type: ['string', 'null'], pattern: '^(E|P)[1-9][0-9]*$' } }),
      },
      ['text', 'who', 'weight', ...(series ? ['follows'] : [])],
    ),
  );

export function peoplePrompt(user: string, timeline: keyof typeof TIMELINE, withEvents: boolean, guises = false, series = false): AiStepRequest {
  const eventsFirst = series && withEvents;
  return {
    system: [
      peopleInstructions(series),
      TIMELINE[timeline],
      ...(guises ? [GUISES] : []),
      ...(series
        ? [
            SERIES_ROW_RULES,
            'A death recorded in an earlier book is history. Follow this book’s evidence about whether the person is alive or deceased.',
            'A carried line holds who this person is across the series: what they are, their origin, their group and the tie that defines them. Keep that lasting identity across the carried line and identity facts for a full card, or in the line and intro for a brief card. Send a new line or brief intro only to add a lasting fact, when this book shows their standing has changed for good, or to correct a fact this chapter shows was never true. Preserve the carried line at the first appearance. In later chapters the line can change, and the identity facts keep the lasting details.',
            SERIES_CAUSE_RULE,
            ...(withEvents ? [SERIES_NEW_CAUSE_RULE] : []),
          ]
        : []),
      withEvents ? eventInstructions(series) : 'Write only people changes. Do not record events.',
      ...(series && withEvents ? [SERIES_EVENT_RULES] : []),
      withEvents ? `Answer with JSON only as ${answer(eventsFirst, '"people":[]', '"events":[]')}.` : 'Answer with JSON only as {"people":[]}.',
    ].join('\n\n'),
    user,
    schema: object(
      eventsFirst
        ? { events: events(series), people: people(timeline === 'earlier', guises, series) }
        : { people: people(timeline === 'earlier', guises, series), ...(withEvents && { events: events(series) }) },
      ['people'],
    ),
    maxOutputTokens: 14000,
    effort: 'medium',
  };
}
