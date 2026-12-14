import { describe, expect, it } from 'vitest';

import { parseAuthors } from './list-authors';

describe('parseAuthors', () => {
  it.each([
    ['Alexander C. Karp and Nicholas W. Zamiska', ['Alexander C. Karp', 'Nicholas W. Zamiska']],
    ['Ann Leckie, Nghi Vo, and Martha Wells', ['Ann Leckie', 'Nghi Vo', 'Martha Wells']],
    ['Haruki Murakami, translated by Philip Gabriel', ['Haruki Murakami']],
    ['Rob Edwards, illustrated by Sean Hill and Alex Paterson, cover illustration by Nikolas Draper-Ivey', ['Rob Edwards']],
    ['Jason Rekulak with illustrations by Doogie Horner and Will Staehle', ['Jason Rekulak']],
    ['Gisèle Pelicot, with Judith Perrignon, translated by Natasha Lehrer', ['Gisèle Pelicot']],
    ['David McCullough, Dorie McCullough Lawson (contributor), Michael Hill (contributor)', ['David McCullough']],
    ['Michael Lewis (editor)', ['Michael Lewis']],
    ['edited by Jonathan Strahan', ['Jonathan Strahan']],
    ['Xueting C Ni, various Chinese authors and translators', ['Xueting C Ni']],
    ['Darby Saxbe, Ph.D.', ['Darby Saxbe']],
    ['Walter M. Miller, Jr. and Ray Nayler', ['Walter M. Miller Jr.', 'Ray Nayler']],
    ['Andy Sand and Edith Withers', ['Andy Sand', 'Edith Withers']],
    ['various authors', []],
    ['', []],
  ])('reads "%s"', (credit, authors) => {
    expect(parseAuthors(credit)).toEqual(authors);
  });
});
