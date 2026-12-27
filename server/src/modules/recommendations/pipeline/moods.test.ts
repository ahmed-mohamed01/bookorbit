import { describe, expect, it } from 'vitest';

import type { FeelAxes } from './feel';
import { moodsOf } from './moods';

const axis = (value: number, confidence = 1) => ({ value, confidence });
const moods = (axes: FeelAxes) => moodsOf({ version: 1, themes: [], axes });

describe('moodsOf', () => {
  it.each([
    [{ tone: axis(0.9) }, ['light']],
    [{ stakes: axis(0.1) }, []],
    [{ violence: axis(0.1) }, []],
    [{ stakes: axis(0.1), violence: axis(0.1) }, ['light']],
    [{ tone: axis(0.1), violence: axis(0.1) }, ['dark']],
    [{ tone: axis(0.9), stakes: axis(0.1), violence: axis(0.9) }, ['dark']],
    [{ tone: axis(0.1) }, ['dark']],
    [{ violence: axis(0.9) }, ['dark']],
    [{ stakes: axis(0.9), wonder: axis(0.9) }, ['epic']],
    [{ stakes: axis(0.9) }, ['epic']],
    [{ stakes: axis(0.9), wonder: axis(0.5) }, []],
    [{ pace: axis(0.9) }, ['quick']],
    [{ density: axis(0.1) }, ['quick']],
    [{ humour: axis(0.9) }, ['funny']],
    [{ humour: axis(0.9, 0.3), tone: axis(0.7), density: axis(0.3) }, []],
    [{}, []],
  ] satisfies [FeelAxes, string[]][])('derives moods from saved axes %j', (axes, expected) => {
    expect(moods(axes)).toEqual(expected);
  });
});
