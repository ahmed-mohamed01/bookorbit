import { describe, expect, it } from 'vitest';

import { readWikiTables, type WikiCell } from './wikitext-table';

const texts = (rows: WikiCell[][]) => rows.map((row) => row.map(({ text }) => text));
const table = (...lines: string[]) => ['{| class="wikitable"', ...lines, '|}'].join('\n');
const cell = (content: string) => readWikiTables(table('! Text', '|-', `| ${content}`))[0].rows[0][0];

describe('readWikiTables', () => {
  it('reads cells split by lines and by double marks', () => {
    const text = table(
      '|+ Caption',
      '|-',
      '! scope="col"|Year !! Author(s)',
      "!'''Title'''",
      '|-style="background:red"',
      '| 2026 || A. Writer',
      "|''Book''",
    );

    const [{ header, rows }] = readWikiTables(text);
    expect(header).toEqual(['year', 'author(s)', 'title']);
    expect(texts(rows)).toEqual([['2026', 'A. Writer', 'Book']]);
  });

  it('reads a header that follows the table start without a row mark', () => {
    const [{ header, rows }] = readWikiTables('{|\n!Year\n!Award\n|-\n|1969\n|Winner\n|}');
    expect(header).toEqual(['year', 'award']);
    expect(texts(rows)).toEqual([['1969', 'Winner']]);
  });

  it('fills cells that span rows and columns', () => {
    const text = table(
      '! A !! B !! C',
      '|-',
      '!rowspan=3 style=font-weight:normal|1',
      '|rowspan="2"|x||y',
      '|-',
      '|z',
      '|-',
      '|colspan="2"|w',
      '|-',
      '|2',
    );

    expect(texts(readWikiTables(text)[0].rows)).toEqual([
      ['1', 'x', 'y'],
      ['1', 'x', 'z'],
      ['1', 'w', 'w'],
      ['2', '', ''],
    ]);
  });

  it('limits absurd spans and ignores empty rows', () => {
    const text = table('! A !! B', '|-', '|-', '|colspan="999999999" rowspan="999999999"|x', '|-', '|-', '|y', '|-');
    expect(texts(readWikiTables(text)[0].rows)).toEqual([
      ['x', 'x'],
      ['x', 'x'],
    ]);
  });

  it('accepts an attribute with an unclosed quote', () => {
    const text = table('! Year !! Title', '|-', '! rowspan="2" style="font-weight:normal;| [[2025 in literature|2025]]', '| One', '|-', '| Two');
    expect(texts(readWikiTables(text)[0].rows)).toEqual([
      ['2025', 'One'],
      ['2025', 'Two'],
    ]);
  });

  it.each([
    ['[[The Safekeep]]', 'The Safekeep'],
    ['[[Katabasis (novel)|Katabasis]]', 'Katabasis'],
    ["''[['Salem's Lot]]''", "'Salem's Lot"],
    ["'''''Bold''''' and ''italic''", 'Bold and italic'],
    ['{{sortname|T.|Kingfisher|Ursula Vernon}}', 'T. Kingfisher'],
    ['{{sortname|Yael|Goldstein-Love |nolink=1}}', 'Yael Goldstein-Love'],
    ['{{sortname|Pat|Murphy|dab=writer}}', 'Pat Murphy'],
    ['{{sortname|last= Grenville|first= Kate}}', 'Kate Grenville'],
    ["''{{sortname|1=A|2=Spell of Winter|link=A Spell of Winter}}''", 'A Spell of Winter'],
    ["{{sort|Clone|[[The Clone (novel)|''The Clone'']]}}", 'The Clone'],
    ["''{{Sort|Persians, The|The Persians}}''", 'The Persians'],
    ['{{sort|Alone}}', 'Alone'],
    ['{{nowrap|1=One {{lang|fr|Deux}}}}', 'One Deux'],
    ['{{sronly|Hidden}}', 'Hidden'],
    ['{{ill|Ana Autora|es|Ana Autora (escritora)}}', 'Ana Autora'],
    ['{{Interlanguage link|Ana Autora (writer)|es|lt=Ana Autora}}', 'Ana Autora'],
    ["''Salem{{'}}s Lot''", "Salem's Lot"],
    ['1914{{ndash}}1918', '1914\u20131918'],
    ['Home{{snd}}A Novel', 'Home \u2013 A Novel'],
    ['{{nobr|A Long Title}}', 'A Long Title'],
    ['Title{{efn|A note with {{cite web|title=Other|url=http://x/?a=b}}}}', 'Title'],
    ['Title<ref name="a" /><ref>One | [[two]] || three</ref> end', 'Title end'],
    ['Title<!-- | [[ {{ -->', 'Title'],
    ['Smith&nbsp;&amp; Sons<br />Ltd<small>(UK)</small>', 'Smith & Sons Ltd(UK)'],
    ['&lt;script&gt;alert(1)&lt;/script&gt;', 'alert(1)'],
  ])('shows %s as plain text', (wikitext, shown) => {
    expect(cell(wikitext).text).toBe(shown);
  });

  it.each([
    ['{{unheard of|Ana Autora}}', true],
    ['{{unheard of}}*', true],
    ['{{unheard of|x}} Ana Autora', false],
    ['{{efn|A note}}', false],
    ['', false],
  ])('tells a cell an unknown template left empty from others: %s', (wikitext, unreadable) => {
    expect(cell(wikitext).unreadable).toBe(unreadable);
  });

  it.each([
    ['[[A. One]]<br>[[B. Two]]', ['A. One', 'B. Two']],
    ['{{sortname|A.|One}}* and {{sortname|B.|Two}}*', ['A. One*', 'B. Two*']],
    ['A. One & B. Two', ['A. One', 'B. Two']],
    ['A. One &amp; B. Two', ['A. One', 'B. Two']],
    ['A. One,<br />and B. Two', ['A. One', 'B. Two']],
    ['A. One and<br />B. Two', ['A. One', 'B. Two']],
    ['{{sortname|Ann and Bob|Pair}}', ['Ann and Bob Pair']],
    ['[[Ann and Bob Pair]]', ['Ann and Bob Pair']],
    ['{{nobr|Ann & Bob Pair}} and C. Three', ['Ann & Bob Pair', 'C. Three']],
    ['A. One (translated by B. Two and C. Three)', ['A. One (translated by B. Two and C. Three)']],
    ['A. One<br>(as B. Two)', ['A. One (as B. Two)']],
    ['Alexandra Sandoval', ['Alexandra Sandoval']],
  ])('lists the names in %s', (wikitext, names) => {
    expect(cell(wikitext).names).toEqual(names);
  });

  it('joins a list that runs across lines', () => {
    const text = table('! Judges !! Title', '|-', '|', '*[[W. L. Webb]] (chair)', '*[[David Farrer]]', '| Book');
    expect(texts(readWikiTables(text)[0].rows)).toEqual([['W. L. Webb (chair) David Farrer', 'Book']]);
  });

  it('keeps a row together when a note spans lines that look like table marks', () => {
    const text = table('! A !! B', '|-', '| One<ref>{{cite web', '| title=x', '|-', '|}}</ref>', '| Two{{efn|1=', '|-', '| x }}');
    expect(texts(readWikiTables(text)[0].rows)).toEqual([['One', 'Two']]);
  });

  it('keeps reading after a template that is never closed', () => {
    const text = table('! A !! B', '|-', '| {{sortname|One', '| Two', '|-', '| Three', '| Four');
    expect(texts(readWikiTables(text)[0].rows)[1]).toEqual(['Three', 'Four']);
  });

  it('ignores a table inside a comment', () => {
    expect(readWikiTables(`<!-- ${table('! A', '|-', '| x')} -->text`)).toEqual([]);
  });

  it.each([
    ['no table', 'Only prose.'],
    ['a table that never ends', '{|\n! A\n|-\n| x'],
    ['a second table that never ends', `${table('! A', '|-', '| x')}\n{|\n! A\n|-\n| y`],
    ['a comment that never ends', `${table('! A', '|-', '| x')}\n{|\n! A\n|-\n| y <!-- \n|}`],
    ['a table that starts inside another', '{|\n! A\n|-\n| x\n{|\n! B\n|}'],
  ])('reads nothing from %s', (_name, text) => {
    expect(readWikiTables(text)).toEqual([]);
  });

  it.each([
    ['templates', '{{'],
    ['links', '[['],
    ['references', '<ref>'],
    ['references without an end', '<ref '],
    ['comments', '<!--'],
    ['tags', '<b>'],
    ['line breaks', '<br>'],
    ['names', ' and x'],
    ['brackets', '('],
    ['quotes', "''"],
    ['spaces', ' '],
    ['cells', '||'],
    ['rows', '\n|-\n|'],
    ['spans', 'rowspan='],
    ['nested templates', '{{sort|'],
  ])('finishes quickly on a megabyte of %s', (_name, piece) => {
    const filler = piece.repeat(Math.ceil(1_000_000 / piece.length));
    const started = performance.now();
    readWikiTables(`{|\n! A\n|-\n| rowspan=${filler}`);
    readWikiTables(`{|\n! A\n|-\n| rowspan=${filler}| x\n|}`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('survives a deep stack of closed templates', () => {
    expect(cell(`${'{{sort|'.repeat(50_000)}x${'}}'.repeat(50_000)} y`).text).toBe('y');
  });
});
