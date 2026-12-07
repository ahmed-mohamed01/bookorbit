import { describe, expect, it } from 'vitest';

import type { CardRow, CardState } from './card-state';
import { contentWords } from './card-state';
import { hasWorldDescription, progressCheck, WORLD_DESCRIPTION_SYSTEM, worldDescriptionRequest } from './world-description';
import { keptDraft } from './world-step';

const tidemarking: CardRow = { id: 4, name: 'Tidemarking', kind: 'idea', tier: 'full' };

function card(overrides: Partial<CardState> = {}): CardState {
  return {
    tier: 'full',
    texts: { line: { text: 'a river magic of the pilots', from: 1 } },
    lists: { works: [{ text: 'only works when the tide turns', from: 1, era: 'present' }] },
    appearances: 1,
    seenPresent: true,
    ...overrides,
  };
}

describe('world descriptions', () => {
  it('describes full world cards only', () => {
    expect(hasWorldDescription(tidemarking)).toBe(true);
    expect(hasWorldDescription({ ...tidemarking, tier: 'brief' })).toBe(false);
    expect(hasWorldDescription({ ...tidemarking, kind: 'character' })).toBe(false);
  });

  it('writes one for a card without a description, from its line, live facts, extra texts and scenes', () => {
    const state = card({
      texts: { line: { text: 'a river magic of the pilots', from: 1 }, inStory: { text: 'Maren reads the foam.', from: 2 } },
      lists: {
        works: [
          { text: 'only works when the tide turns', from: 1, era: 'present' },
          { text: 'needs a full moon', from: 1, until: 2, era: 'present' },
        ],
      },
    });
    const request = worldDescriptionRequest(tidemarking, state, undefined, ['Tidemarking failed again.']);
    expect(request?.system).toBe(WORLD_DESCRIPTION_SYSTEM);
    expect(JSON.parse(request!.user)).toEqual({
      name: 'Tidemarking',
      kind: 'idea',
      line: 'a river magic of the pilots',
      'How it works': ['only works when the tide turns'],
      'In the story': 'Maren reads the foam.',
      scenes: ['Tidemarking failed again.'],
    });
  });

  it('rewrites a draft the world card just wrote, with the draft as input, and otherwise waits for three fact changes', () => {
    const described = card({ texts: { line: { text: 'a river magic', from: 1 }, intro: { text: 'Tidemarking is a magic.', from: 3 } } });
    expect(JSON.parse(worldDescriptionRequest(tidemarking, described, 'Tidemarking is a magic.', [])!.user).draft).toBe('Tidemarking is a magic.');
    expect(worldDescriptionRequest(tidemarking, described, undefined, [])).toBeUndefined();
    const facts = (texts: string[]) => ({ ...described, lists: { works: texts.map((text, i) => ({ text, from: 4 + i, era: 'present' as const })) } });
    expect(worldDescriptionRequest(tidemarking, facts(['fact 4', 'fact 5', 'fact 6']), undefined, [])).toBeDefined();
    expect(worldDescriptionRequest(tidemarking, facts(['fact 4', 'now Level 2', 'upgraded to +3']), undefined, [])).toBeUndefined();
  });

  it('waits for a required timeline role', () => {
    expect(worldDescriptionRequest({ ...tidemarking, timelineRoleRequired: true }, card(), undefined, [])).toBeUndefined();
    const role = card({ texts: { line: { text: 'a river magic', from: 1 }, role: { text: 'part of the main story', from: 1 } } });
    expect(worldDescriptionRequest({ ...tidemarking, timelineRoleRequired: true }, role, undefined, [])).toBeDefined();
  });

  it('carries an earlier book description forward in a series, even when a new draft replaces it', () => {
    const earlier = { text: 'Tidemarking is a magic.', from: 1, origin: { book: 1, chapter: 'ch. 2', at: { s: 2, end: true } } };
    const drafted = card({ texts: { line: { text: 'a river magic', from: 1 }, intro: { text: 'Tidemarking reads foam.', from: 4 } } });
    const request = worldDescriptionRequest(tidemarking, drafted, 'Tidemarking reads foam.', [], true, earlier);
    expect(request?.system).toContain('previousDescription');
    expect(JSON.parse(request!.user)).toMatchObject({ previousDescription: 'Tidemarking is a magic.', draft: 'Tidemarking reads foam.' });
  });

  it('leaves level and upgrade progress out, except for an entry about levels itself', () => {
    const works = ['senses Mana through a core', 'currently at Level 2', 'upgraded to +5', 'listed as Excavation Level 1 (II)'].map((text) => ({
      text,
      from: 1,
      era: 'present' as const,
    }));
    const facts = (row: CardRow) => JSON.parse(worldDescriptionRequest(row, card({ lists: { works } }), undefined, [])!.user)['How it works'];
    expect(facts({ ...tidemarking, name: 'Mana Sense' })).toEqual(['senses Mana through a core']);
    expect(facts({ ...tidemarking, name: 'Level' })).toHaveLength(4);
  });

  it('drops upgrade progress from the line too', () => {
    const eyes = { ...tidemarking, name: 'Eyes' };
    const line = (text: string) => JSON.parse(worldDescriptionRequest(eyes, card({ texts: { line: { text, from: 1 } } }), undefined, [])!.user).line;
    expect(line('Mutation improving eyesight, raised to +2.')).toBe('Mutation improving eyesight');
    expect(line('a river magic of the pilots')).toBe('a river magic of the pilots');
  });

  it('sends nothing when there is no line or fact to describe', () => {
    expect(worldDescriptionRequest(tidemarking, card({ texts: {}, lists: {} }), undefined, [])).toBeUndefined();
  });

  it('cleans a draft kept after a rejected description, or drops it when its opening fails', () => {
    const scenes = ['Anthony spent one Skill Point on Stealth.'].map(contentWords);
    const keep = (draft: string) => keptDraft(draft, scenes, contentWords('Stealth'), progressCheck({ name: 'Stealth' }));
    expect(keep('Stealth is a skill for remaining unseen. Anthony bought it for one Skill Point.')).toBe('Stealth is a skill for remaining unseen.');
    expect(keep('Stealth is a skill for remaining unseen. He has upgraded it to +5.')).toBe('Stealth is a skill for remaining unseen.');
    expect(keep('Stealth is the Level 10 upgrade of Hiding. It hides the user.')).toBeUndefined();
    expect(keep('Stealth is a skill for remaining unseen.')).toBe('Stealth is a skill for remaining unseen.');
  });
});
