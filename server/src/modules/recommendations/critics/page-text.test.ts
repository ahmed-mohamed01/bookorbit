import { describe, expect, it } from 'vitest';

import { PageComplexityError } from '../web/web-page.text';
import { loadPage, wholeSentences } from './page-text';

describe('loadPage', () => {
  it('refuses a page built to be slow to read', () => {
    expect(() => loadPage('<i class="cover-container"><a>'.repeat(1_000))).toThrow(PageComplexityError);
    expect(loadPage('<p>Plain</p>')('p').text()).toBe('Plain');
  });
});

describe('wholeSentences', () => {
  it.each([
    ['One. Two! Three?', ['One.', 'Two!', 'Three?']],
    ['Mr. Writer met Dr. No in the U.S. office. Then J. Doe left.', ['Mr. Writer met Dr. No in the U.S. office.', 'Then J. Doe left.']],
    ['He said “stay.” “Go,” she said.', ['He said “stay.”', '“Go,” she said.']],
    ['A book (2009, etc.) and more. No end', ['A book (2009, etc.) and more.']],
    ['Slow … but good … Then it ends.', ['Slow … but good …', 'Then it ends.']],
    ['Version 2.5 is out.', ['Version 2.5 is out.']],
    ['', []],
  ])('splits "%s"', (text, sentences) => {
    expect(wholeSentences(text)).toEqual(sentences);
  });

  it('reads a long run of marks once', () => {
    const startedAt = performance.now();
    wholeSentences(`${'.'.repeat(500_000)}x`);
    wholeSentences('.x'.repeat(250_000));
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });
});
