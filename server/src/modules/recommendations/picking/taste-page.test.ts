import { describe, expect, it } from 'vitest';

import type { BuiltSection } from '../pipeline/pick-scoring';
import { fillsThePage } from './taste-page';

const row = (id: string, ...books: string[]) => ({ id, items: books.map((workKey) => ({ workKey })) }) as unknown as BuiltSection;
const today = [row('for_you', 'a', 'b'), row('genre:fantasy', 'b', 'c')];

describe('fillsThePage', () => {
  it('counts each book once, on either page', () => {
    expect(fillsThePage([row('for_you', 'x', 'y'), row('taste:east', 'y', 'z')], today)).toBe(true);
    expect(fillsThePage([row('for_you', 'x', 'y'), row('taste:east', 'x', 'y')], today)).toBe(false);
  });

  it('wants a row made by taste, however many books', () => {
    expect(fillsThePage([row('for_you', 'a', 'b', 'c', 'd')], today)).toBe(false);
  });
});
