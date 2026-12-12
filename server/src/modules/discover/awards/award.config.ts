export type AwardId = 'hugo' | 'nebula' | 'clarke' | 'world_fantasy' | 'booker' | 'womens_prize';

export interface AwardConfig {
  id: AwardId;
  title: string;
  category: string | null;
  page: string;
  /** Added to the page's year where it lists the year of publication rather than the ceremony. */
  yearOffset: 0 | 1;
  /** The month the award is usually given, from 1. */
  month: number;
}

export const AWARDS: readonly AwardConfig[] = [
  { id: 'hugo', title: 'Hugo Award', category: 'Best Novel', page: 'Hugo Award for Best Novel', yearOffset: 0, month: 8 },
  { id: 'nebula', title: 'Nebula Award', category: 'Best Novel', page: 'Nebula Award for Best Novel', yearOffset: 1, month: 6 },
  { id: 'clarke', title: 'Arthur C. Clarke Award', category: null, page: 'Arthur C. Clarke Award', yearOffset: 0, month: 6 },
  { id: 'world_fantasy', title: 'World Fantasy Award', category: 'Best Novel', page: 'World Fantasy Award\u2014Novel', yearOffset: 0, month: 11 },
  {
    id: 'booker',
    title: 'Booker Prize',
    category: null,
    page: 'List of winners and nominated authors of the Booker Prize',
    yearOffset: 0,
    month: 11,
  },
  {
    id: 'womens_prize',
    title: "Women's Prize for Fiction",
    category: null,
    page: "List of Women's Prize for Fiction winners",
    yearOffset: 0,
    month: 6,
  },
];
