import { describe, expect, it } from 'vitest';

import { JSDOM } from 'jsdom';

import { cfiPointToCollapsedCp, parseChapterDocument } from '../../position-converter/position-converter.core';
import { rawSectionText } from '../../story-guides/text/section-text';
import { collapsedHint, peekCfi } from './story-guide-peek.core';

const xhtml = '<html><head/><body>\n  <h1>Chapter 2</h1>\n  <p>The door opened.</p>\n  <p>The lantern went out. The door opened.</p>\n</body></html>';
const doc = parseChapterDocument(xhtml);
/** The guide's raw offset, from the same text extraction the guide build runs on the section. */
const guideText = rawSectionText(new JSDOM(xhtml, { contentType: 'application/xhtml+xml' }).window.document).text;
const raw = (needle: string, from = 0) => guideText.indexOf(needle, from);
function landsOn(cfi: string | undefined, quote: string, from = 0) {
  expect(cfi).toBeDefined();
  expect(cfiPointToCollapsedCp(doc, cfi!)).toBe(doc.index.collapsed.indexOf(quote, from));
}

describe('story guide peek CFI', () => {
  it('lands on the quote in the anchor spine section', () => {
    const target = peekCfi(doc, { s: 3, o: raw('The lantern'), q: 'The lantern went out.' });
    expect(target?.precision).toBe('exact');
    expect(target?.cfi.startsWith('epubcfi(/6/8!')).toBe(true);
    landsOn(target?.cfi, 'The lantern went out.');
  });

  it('uses the raw offset to pick between repeats of a quote', () => {
    const second = raw('The door opened.', raw('The lantern'));
    const later = doc.index.collapsed.indexOf('The door opened.', doc.index.collapsed.indexOf('lantern'));
    expect(collapsedHint(doc, second)).toBeGreaterThan(doc.index.collapsed.indexOf('lantern'));
    landsOn(peekCfi(doc, { s: 3, o: second, q: 'The door opened.' })?.cfi, 'The door opened.', later);
    landsOn(peekCfi(doc, { s: 3, o: raw('The door'), q: 'The door opened.' })?.cfi, 'The door opened.');
  });

  it('tolerates whitespace differences in the quote', () => {
    expect(peekCfi(doc, { s: 3, q: 'The  lantern\nwent out.' })?.precision).toBe('exact');
  });

  it('falls back to the section start without a findable quote', () => {
    for (const place of [{ s: 3 }, { s: 3, o: 4, q: 'Not in this section.' }]) {
      const target = peekCfi(doc, place);
      expect(target?.precision).toBe('chapter');
      landsOn(target?.cfi, 'Chapter 2');
    }
  });

  it('gives nothing for a section without text', () => {
    expect(peekCfi(parseChapterDocument('<html><head/><body><img src="a.png"/></body></html>'), { s: 0 })).toBeNull();
  });
});
