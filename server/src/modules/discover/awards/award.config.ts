import type { DiscoverAwardId } from '@bookorbit/types';

export type AwardId = DiscoverAwardId;

export interface AwardConfig {
  id: AwardId;
  title: string;
  shortTitle: string;
  category: string | null;
  page: string;
  /** The results table lists winners only. */
  winnersOnly?: boolean;
  /** Added to the page's year where it lists the year of publication rather than the ceremony. */
  yearOffset: 0 | 1;
  /** The month the award is usually given, from 1. */
  month: number;
  /** Header names this page uses in place of the usual author and title columns. */
  authorHeader?: string;
  titleHeader?: string;
  /** A column filled only on a winner's row, for a page that marks winners by row colour alone. */
  winnerHeader?: string;
  /** The fewest books a complete year lists, for an award that named no finalists in its early years. */
  minBooks?: number;
  /** No longer given, so its last year stays in the archive but out of the shelves. */
  ended?: true;
}

/** These awards are for books published in English. */
export const AWARD_LANGUAGE = 'en';

export const AWARDS: readonly AwardConfig[] = [
  { id: 'hugo', title: 'Hugo Award', shortTitle: 'Hugo', category: 'Best Novel', page: 'Hugo Award for Best Novel', yearOffset: 0, month: 8 },
  { id: 'nebula', title: 'Nebula Award', shortTitle: 'Nebula', category: 'Best Novel', page: 'Nebula Award for Best Novel', yearOffset: 1, month: 6 },
  {
    id: 'clarke',
    title: 'Arthur C. Clarke Award',
    shortTitle: 'Arthur C. Clarke',
    category: null,
    page: 'Arthur C. Clarke Award',
    yearOffset: 0,
    month: 6,
  },
  {
    id: 'world_fantasy',
    title: 'World Fantasy Award',
    shortTitle: 'World Fantasy',
    category: 'Best Novel',
    page: 'World Fantasy Award\u2014Novel',
    yearOffset: 0,
    month: 11,
  },
  {
    id: 'booker',
    title: 'Booker Prize',
    shortTitle: 'Booker',
    category: null,
    page: 'List of winners and nominated authors of the Booker Prize',
    yearOffset: 0,
    month: 11,
  },
  {
    id: 'womens_prize',
    title: "Women's Prize for Fiction",
    shortTitle: "Women's Prize",
    category: null,
    page: "List of Women's Prize for Fiction winners",
    yearOffset: 0,
    month: 6,
  },
  {
    id: 'locus_sf',
    title: 'Locus Award',
    shortTitle: 'Locus SF',
    category: 'Science Fiction Novel',
    page: 'Locus Award for Best Science Fiction Novel',
    winnersOnly: true,
    yearOffset: 0,
    month: 6,
  },
  {
    id: 'locus_fantasy',
    title: 'Locus Award',
    shortTitle: 'Locus Fantasy',
    category: 'Fantasy Novel',
    page: 'Locus Award for Best Fantasy Novel',
    winnersOnly: true,
    yearOffset: 0,
    month: 6,
  },
  {
    id: 'national_book',
    title: 'National Book Award',
    shortTitle: 'National Book Award',
    category: 'Fiction',
    page: 'National Book Award for Fiction',
    yearOffset: 0,
    month: 11,
  },
  {
    id: 'pulitzer',
    title: 'Pulitzer Prize',
    shortTitle: 'Pulitzer',
    category: 'Fiction',
    page: 'Pulitzer Prize for Fiction',
    titleHeader: 'work',
    winnerHeader: 'genre(s)',
    minBooks: 1,
    yearOffset: 0,
    month: 5,
  },
  { id: 'edgar', title: 'Edgar Award', shortTitle: 'Edgar', category: 'Best Novel', page: 'Edgar Award for Best Novel', yearOffset: 0, month: 4 },
  {
    id: 'stoker',
    title: 'Bram Stoker Award',
    shortTitle: 'Bram Stoker',
    category: 'Novel',
    page: 'Bram Stoker Award for Novel',
    authorHeader: 'recipient',
    yearOffset: 1,
    month: 6,
  },
  {
    id: 'bsfa',
    title: 'BSFA Award',
    shortTitle: 'BSFA',
    category: 'Best Novel',
    page: 'BSFA Award for Best Novel',
    titleHeader: 'work',
    yearOffset: 1,
    month: 4,
  },
  {
    id: 'rita',
    title: 'RITA Award',
    shortTitle: 'RITA',
    category: null,
    page: 'RITA Award',
    winnersOnly: true,
    ended: true,
    yearOffset: 0,
    month: 7,
  },
];
