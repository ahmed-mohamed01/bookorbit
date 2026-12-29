import { describe, expect, it } from 'vitest';

import type { DiscoverTitle } from '../providers/audible-similar.client';
import { isOwnBook } from './store-match';

type Found = [title: string, subtitle?: string | null, series?: [name: string, index: string | null][]];

function matches(own: string, [title, subtitle = null, series = []]: Found): boolean {
  return isOwnBook({ title, subtitle, series: series.map(([name, index]) => ({ asin: null, name, index })) } as unknown as DiscoverTitle, own);
}

describe('isOwnBook', () => {
  it.each<[string, Found]>([
    ['Mark of the Fool', ['Mark of the Fool', 'A Progression Fantasy Epic']],
    ['Mark of the Fool', ['Mark of the Fool', 'A Progression Fantasy Epic', [['Mark of the Fool', '1']]]],
    ['Columbus Day', ['Columbus Day', 'Expeditionary Force, Book 1', [['Expeditionary Force', '1']]]],
    ['Columbus Day', ['Columbus Day (Expeditionary Force, Book 1)']],
    ["The Dictator's Handbook", ["The Dictator's Handbook", 'Why Bad Behavior is Almost Always Good Politics']],
    [
      "The Dictator's Handbook: Why Bad Behavior Is Almost Always Good Politics",
      ["The Dictator's Handbook", 'Why Bad Behavior is Almost Always Good Politics'],
    ],
    ['Unsouled', ['Unsouled', null, [['Cradle', '1']]]],
    ['Soulsmith', ['Soulsmith', 'Cradle, Book 2', [['Cradle', '2']]]],
    ['Words of Radiance', ['Words of Radiance', 'Book Two of the Stormlight Archive']],
    ['Words of Radiance', ['Words of Radiance', 'Book 2', [['The Stormlight Archive', '2']]]],
    ['Words of Radiance (The Stormlight Archive, Book 2)', ['Words of Radiance', null, [['The Stormlight Archive', '2']]]],
    ['Words of Radiance (The Stormlight Archive, Book 2)', ['Words of Radiance']],
    ['Mark of the Fool (Book 6)', ['Mark of the Fool', 'Book 6']],
    ['Mark of the Fool 6', ['Mark of the Fool 6', null, [['Mark of the Fool', '6']]]],
    ['The 100', ['The 100', null, [['The 100', '1']]]],
    ['The Martian: A Novel', ['The Martian']],
    ['The Martian', ['The Martian: A Novel']],
    ['Dog Man: Grime and Punishment', ['Dog Man', 'Grime and Punishment', [['Dog Man', '9']]]],
  ])('takes %s for %j', (own, found) => expect(matches(own, found)).toBe(true));

  it.each<[string, Found]>([
    ['Mark of the Fool', ['Mark of the Fool', null, [['Mark of the Fool', '6']]]],
    ['Mark of the Fool', ['Mark of the Fool', null, [['Mark of the Fool Series', '6']]]],
    ['Mark of the Fool', ['Mark of the Fool', 'Book 6', [['Mark of the Fool', '6']]]],
    ['Mark of the Fool', ['Mark of the Fool', 'Book 6']],
    ['Mark of the Fool', ['Mark of the Fool', 'Mark of the Fool, Book 6']],
    ['Mark of the Fool', ['Mark of the Fool', 'A Progression Fantasy Epic, Book 6']],
    ['Mark of the Fool', ['Mark of the Fool', 'Mark of the Fool 6']],
    ['Mark of the Fool', ['Mark of the Fool', 'VI']],
    ['Mark of the Fool', ['Mark of the Fool (Book 6)']],
    ['Mark of the Fool', ['Mark of the Fool: Book 6']],
    ['Mark of the Fool', ['Mark of the Fool, Book 6']],
    ['Mark of the Fool', ['Mark of the Fool: A Different Tale']],
    ['Mark of the Fool (Book 6)', ['Mark of the Fool']],
    ['Mark of the Fool (Book 6)', ['Mark of the Fool', null, [['Mark of the Fool', '1']]]],
    ['Words of Radiance (The Stormlight Archive, Book 2)', ['Words of Radiance', null, [['The Stormlight Archive', '3']]]],
    ['The Sandman', ['The Sandman: Act II']],
    ['The Sandman', ['The Sandman', 'Act II']],
    ['The Sandman: Act II', ['The Sandman']],
    ['The Final Empire', ['The Final Empire: Part 2']],
    ['The Final Empire', ['The Final Empire', 'Part 2']],
    ['The Final Empire', ['The Final Empire: A GraphicAudio Production']],
    ['The Final Empire', ['The Final Empire', 'Mistborn, Book 1 (GraphicAudio)']],
    ['The Final Empire', ['The Final Empire [Graphic Audio]']],
    ['The Martian', ['The Martian', 'Study Guide']],
    ['The Martian', ['The Martian: Study Guide']],
    ['The Martian', ['The Martian (Summary)']],
    ['The Martian', ['The Martian', 'Books 1-3']],
  ])('does not take %s for %j', (own, found) => expect(matches(own, found)).toBe(false));
});
