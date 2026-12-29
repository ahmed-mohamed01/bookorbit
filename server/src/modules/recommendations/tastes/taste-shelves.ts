import type { BookRecord } from '../pipeline/book-record';

export type Shelf = 'speculative' | 'thriller' | 'nonfiction';

/** Found anywhere in a subgenre, tag or genre, so "dystopia" also finds "dystopian". Hyphens count as spaces. */
const SHELF_WORDS: Record<Exclude<Shelf, 'nonfiction'>, readonly string[]> = {
  speculative: [
    'science fiction',
    'sci fi',
    'scifi',
    'fantasy',
    'litrpg',
    'gamelit',
    'space opera',
    'cyberpunk',
    'dystopia',
    'speculative',
    'time travel',
    'superhero',
    'xianxia',
    'cultivation',
    'isekai',
    'steampunk',
    'magical realism',
    'post apocalyptic',
    'postapocalyptic',
    'alternate history',
    'magic',
  ],
  thriller: ['thriller', 'suspense', 'mystery', 'crime', 'horror', 'espionage', 'detective'],
};
const WORDED = Object.keys(SHELF_WORDS) as (keyof typeof SHELF_WORDS)[];

/** The kinds of shop shelf a book is on, none when it is on no shelf named here, and null when nothing tells. */
export type Shelves = ReadonlySet<Shelf> | null;

export function shelvesOf({ kind, subgenres, tags }: Pick<BookRecord, 'kind' | 'subgenres' | 'tags'>, genres: readonly string[] = []): Shelves {
  const labels = [...subgenres, ...tags, ...genres]
    .map((label) =>
      label
        .toLowerCase()
        .replace(/[-\s]+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
  if (!labels.length && kind !== 'nonfiction') return null;
  const shelves = new Set<Shelf>(WORDED.filter((shelf) => SHELF_WORDS[shelf].some((word) => labels.some((label) => label.includes(word)))));
  if (kind === 'nonfiction') shelves.add('nonfiction');
  return shelves;
}

/** `unknown`: the taste is on a shelf, and nothing puts the book on one or off it. */
export type ShelfMatch = 'on' | 'off' | 'unknown';

/** Whether a book may be in a taste: on one of the shelves that at least three in four of the taste's books are on. */
export function onShelfOf(taste: readonly { shelves: Shelves }[], shelves: Shelves): ShelfMatch {
  const known = taste.flatMap((book) => book.shelves ?? []);
  const needed = (['speculative', 'thriller', 'nonfiction'] as const).filter(
    (shelf) => known.length > 0 && known.filter((own) => own.has(shelf)).length * 4 >= known.length * 3,
  );
  if (!needed.length) return 'on';
  // Labels that match no word, as a general "Fiction" does, tell no more than no labels.
  if (!shelves?.size) return 'unknown';
  return needed.some((shelf) => shelves.has(shelf)) ? 'on' : 'off';
}
