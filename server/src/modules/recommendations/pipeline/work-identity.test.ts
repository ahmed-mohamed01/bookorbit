import { describe, expect, it } from 'vitest';
import { authorToken, sameWork, seriesToken, shownTitle, shownWorkKey, workKey } from './work-identity';

const w = (title: string, ...authors: string[]) => ({ title, authors });

describe('sameWork', () => {
  it.each([
    ["Hitchhiker's Guide to the Galaxy", "The Hitchhiker's Guide to the Galaxy", 'Douglas Adams'],
    ['It', 'The It', 'Stephen King'],
    ['Wizard of Earthsea', 'A Wizard of Earthsea', 'Ursula K. Le Guin'],
    ['Unkindness of Ghosts', 'An Unkindness of Ghosts', 'Rivers Solomon'],
  ])('identifies %s and %s as the same work', (short, full, author) => {
    expect(sameWork(w(short, author), w(full, author))).toBe(true);
    expect(workKey(w(short, author))).toBe(workKey(w(full, author)));
  });

  it('keeps an article when it is the whole title', () => {
    const title = w('The', 'Douglas Adams');
    expect(sameWork(title, w('The [Audiobook]', 'Douglas Adams'))).toBe(true);
    expect(workKey(title)).not.toBe(workKey(w('', 'Douglas Adams')));
  });

  it('ignores bracketed title parts and author punctuation', () => {
    expect(sameWork(w('We Are Legion (We Are Bob)', 'Dennis E. Taylor'), w('We Are Legion', 'Dennis E Taylor'))).toBe(true);
    expect(sameWork(w('Dune [Special Edition]', 'Frank Herbert'), w('Dune', 'Frank Herbert'))).toBe(true);
  });

  it('matches a bare title against a title with a subtitle in either order', () => {
    const full = w('Extinction: A Military Sci-Fi Thriller', 'Michael Simon');
    const main = w('Extinction', 'Michael Simon');
    expect(sameWork(full, main)).toBe(true);
    expect(sameWork(main, full)).toBe(true);
  });

  it('keeps different subtitles apart even when one full title equals the other main title', () => {
    expect(sameWork(w('Star Wars: Thrawn', 'Timothy Zahn'), w('Star Wars: Treason', 'Timothy Zahn'))).toBe(false);
    expect(sameWork(w('Star Wars: Thrawn', 'Timothy Zahn'), w('Star Wars Thrawn: A Novel', 'Timothy Zahn'))).toBe(false);
  });

  it.each([': Library Edition', ' - Unabridged Edition', ': Deluxe Edition', ' – 10th Anniversary Edition'])(
    'ignores the edition suffix %s on Arcanum Unbounded',
    (suffix) => {
      const title = 'Arcanum Unbounded: The Cosmere Collection';
      const original = w(title, 'Brandon Sanderson');
      const edition = w(title + suffix, 'Brandon Sanderson');
      expect(sameWork(original, edition)).toBe(true);
      expect(workKey(original)).toBe(workKey(edition));
    },
  );

  it('keeps The Last Edition as a full title or meaningful subtitle', () => {
    const lastEdition = w('The Last Edition', 'A. Writer');
    expect(workKey(lastEdition)).not.toBe(workKey(w('', 'A. Writer')));
    expect(workKey(w('The Newspaper: The Last Edition', 'A. Writer'))).not.toBe(workKey(w('The Newspaper', 'A. Writer')));
    expect(sameWork(w('The Newspaper: The Last Edition', 'A. Writer'), w('The Newspaper: The First Edition', 'A. Writer'))).toBe(false);
  });

  it.each([
    ['Saga (Volume 1)', 'Saga (Volume 2)'],
    ['Saga [Vol. 1]', 'Saga [Vol. 2]'],
    ['Saga (Book One)', 'Saga (Book Two)'],
    ['Saga (Part I)', 'Saga (Part II)'],
    ['Saga (Saga, #1)', 'Saga (Saga, #2)'],
    ['Saga (Volume 1)', 'Saga (Volumes 1-3)'],
    ['Saga (Part 1 of 2)', 'Saga (Part 2 of 2)'],
  ])('keeps %s and %s apart', (one, other) => {
    expect(sameWork(w(one, 'A. Writer'), w(other, 'A. Writer'))).toBe(false);
    expect(workKey(w(one, 'A. Writer'))).not.toBe(workKey(w(other, 'A. Writer')));
  });

  it.each([
    ['Dune (Dune Chronicles, Book 1)', 'Dune'],
    ['Dune (Dune Chronicles, Book 1)', 'Dune: A Novel'],
    ['Dune (Dune Chronicles, Book 1)', 'Dune (Dune, #1)'],
    ['Dune (Book One)', 'Dune [Volume 01]'],
  ])('still takes %s and %s for one work', (one, other) => {
    expect(sameWork(w(one, 'Frank Herbert'), w(other, 'Frank Herbert'))).toBe(true);
    expect(sameWork(w(other, 'Frank Herbert'), w(one, 'Frank Herbert'))).toBe(true);
  });

  it('leaves the key of a title without a bracketed number as it was', () => {
    expect(workKey(w('We Are Legion (We Are Bob)', 'Dennis E. Taylor'))).toBe('f8c38aa3abc669d5c9fe6a314d3f8c8c');
    expect(workKey(w('The Final Empire (1 of 3) [Dramatized Adaptation]', 'Brandon Sanderson'))).toBe(
      workKey(w('The Final Empire', 'Brandon Sanderson')),
    );
  });

  it('keeps a title that is entirely in brackets', () => {
    const title = w('[Untitled]', 'A. Writer');
    expect(sameWork(title, title)).toBe(true);
    expect(sameWork(title, w('(Another)', 'A. Writer'))).toBe(false);
    expect(workKey(title)).not.toBe(workKey(w('(Another)', 'A. Writer')));
    expect(shownTitle('(Special Edition)')).toBe('(Special Edition)');
  });

  it('requires a shared usable author token', () => {
    expect(sameWork(w('It', 'Stephen King'), w('It', 'Alexa Chung'))).toBe(false);
    expect(sameWork(w('Beowulf'), w('Beowulf'))).toBe(false);
    expect(sameWork(w('Beowulf', '?'), w('Beowulf', '.'))).toBe(false);
    expect(sameWork(w('Good Omens', 'Neil Gaiman', 'Terry Pratchett'), w('Good Omens', 'Terry Pratchett'))).toBe(true);
  });

  it('preserves differences between non-Latin titles', () => {
    expect(sameWork(w('こころ', '夏目漱石'), w('三四郎', '夏目漱石'))).toBe(false);
    expect(sameWork(w('こころ', '夏目漱石'), w('こころ', '夏目漱石'))).toBe(true);
  });
});

describe('identity tokens', () => {
  it('folds author punctuation and accents while preserving non-Latin letters', () => {
    expect(authorToken('N. K. Jemisin')).toBe(authorToken('N.K. Jemisin'));
    expect(authorToken('Natsume Sōseki')).toBe('natsumesoseki');
    expect(authorToken('夏目漱石')).toBe('夏目漱石');
  });

  it.each(['Series', 'Saga', 'Trilogy', 'Duology', 'Cycle', 'Chronicles'])('strips a leading article and the suffix %s', (suffix) => {
    expect(seriesToken(`The Mistborn ${suffix}`)).toBe(seriesToken('Mistborn'));
  });

  it('hashes the folded full title and the first author token into 32 hexadecimal characters', () => {
    const key = workKey(w('Shroud', 'Adrian Tchaikovsky'));
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(workKey(w('Shroud [Audiobook]', 'Adrian Tchaikovsky', 'Another Author'))).toBe(key);
    expect(workKey(w('Shroud: A Novel', 'Adrian Tchaikovsky'))).not.toBe(key);
    expect(workKey(w('Shroud', 'Another Author', 'Adrian Tchaikovsky'))).not.toBe(key);
  });
});

describe('shownWorkKey', () => {
  it.each(['Saga (Book 2, Special Edition)', 'Saga [Narrated by A Reader, Vol. 3]', 'Saga (Book 2)', 'Dune (Special Edition)', 'Plain'])(
    'survives the round trip through the shown title for %s',
    (title) => {
      const work = w(title, 'A. Writer');
      expect(shownWorkKey(work)).toBe(workKey({ ...work, title: shownTitle(work.title) }));
      expect(shownWorkKey({ ...work, title: shownTitle(work.title) })).toBe(shownWorkKey(work));
    },
  );
});
