import { Award, createLucideIcon, Trophy } from '@lucide/vue'
import type { Component } from 'vue'
import type { DiscoverAwardId, DiscoverAwardMention } from '@bookorbit/types'

function drawn(name: string, d: string): Component {
  return createLucideIcon(name, [['path', { d, key: name }]])
}

// Drawn for this app after each award's trophy or emblem, on Lucide's 24-unit grid. The BSFA has no fixed emblem, and the
// RITA's statuette does not read at this size, so those two are our own.
const locus = drawn('award-locus', 'M7 18.5V12C7 8 9 5 12 2.5 15 5 17 8 17 12v6.5M4.5 18.5h15v3h-15zM12 8.5l1 2.5 2 1-2 1-1 2.5-1-2.5-2-1 2-1z')
const audie = drawn(
  'award-audie',
  'M9.5 2.5h5L21.5 21.5h-19zM12 7a1.7 1.7 0 0 1 1.7 1.7v3.1a1.7 1.7 0 0 1-3.4 0V8.7A1.7 1.7 0 0 1 12 7ZM8.5 12.5c0 4 7 4 7 0M12 15.5V18',
)

const icons: Partial<Record<DiscoverAwardId, Component>> = {
  hugo: drawn(
    'award-hugo',
    'M12 2C10.4 5.5 9.8 9 9.8 13v6h4.4v-6C14.2 9 13.6 5.5 12 2ZM9.8 13C7.5 15 6.5 18 6.5 22l3.3-3M14.2 13c2.3 2 3.3 5 3.3 9l-3.3-3',
  ),
  nebula: drawn(
    'award-nebula',
    'M14.5 9.55C14.5 5.85 9.5 3.85 6 6.05c-3.2 2.1-3.7 6.2-2 9.5M7.5 9.55c0 3.7 5 5.7 8.5 3.5 3.2-2.1 3.7-6.2 2-9.5M16.6 18.25a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0',
  ),
  clarke: drawn('award-clarke', 'M2.5 12a9.5 9.5 0 1 0 19 0 9.5 9.5 0 1 0-19 0M12 5 7.5 20.3M12 5l4.5 15.3M12 13.5v8'),
  world_fantasy: drawn('award-world-fantasy', 'M5 9.5a7 7 0 1 0 14 0 7 7 0 1 0-14 0M12 21.5V9M12 15l-3.5-3.5M12 12.5 15.5 9M7.5 21.5h9'),
  booker: drawn('award-booker', 'M3.5 2.5H17v15H3.5M20.5 6v15.5H7l-3.5-4M7 7.5h6M7 12h6'),
  womens_prize: drawn('award-womens-prize', 'M3 6l4.5 12.5M9.5 6 14 18.5c4.5-3.5 6.5-7 6.5-11M16.5 7.5a2 2 0 1 0 4 0 2 2 0 1 0-4 0'),
  locus_sf: locus,
  locus_fantasy: locus,
  national_book: drawn('award-national-book', 'M12 6.5C9.5 4.5 6.5 4 3 4v14c3.5 0 6.5.5 9 2.5 2.5-2 5.5-2.5 9-2.5V4c-3.5 0-6.5.5-9 2.5ZM12 6.5v14'),
  pulitzer: drawn(
    'award-pulitzer',
    'M2 12a6.5 6.5 0 1 0 13 0 6.5 6.5 0 1 0-13 0M12 6.52A6.5 6.5 0 1 1 12 17.48M6.8 15.5V13.8C5 12.5 5.5 8.5 8.3 8.5c2 0 2.5 1.5 2.5 2.5l.7 1.3h-.7v1.5H9.3v1.7',
  ),
  edgar: drawn(
    'award-edgar',
    'M7.7 9.5C6.5 5 9 2.5 12 2.5S17.5 5 16.3 9.5M8 8.5c2.8 0 4.8-.8 5.5-2.5.5 1.5 1.3 2.3 2.5 2.5 0 4-1.7 6.5-4 6.5s-4-2.5-4-6.5ZM10.5 11.8c1-.8 2-.8 3 0M4.5 21.5c0-3 2.5-4.5 5.5-5M19.5 21.5c0-3-2.5-4.5-5.5-5M4.5 21.5h15',
  ),
  stoker: drawn('award-stoker', 'M4.5 21.5V9.5L8 3l3.5 6.5v12M11.5 11l3.5-2.5 4.5 3.5v9.5M2.5 21.5h19M8 12v2M15.5 21.5V17'),
  bsfa: drawn('award-bsfa', 'M6.8 12a5.2 5.2 0 1 0 10.4 0 5.2 5.2 0 1 0-10.4 0M5.916 11.968A10.5 3.2 -25 1 0 15.886 7.32'),
  rita: drawn('award-rita', 'M12 12.5C8 10 6.5 8 6.5 6c0-3.5 4.3-4 5.5-1.2C13.2 2 17.5 2.5 17.5 6c0 2-1.5 4-5.5 6.5ZM12 12.5v5M7.5 17.5h9v4h-9z'),
  audie_year: audie,
  audie_fiction: audie,
  audie_fantasy: audie,
  audie_sf: audie,
  audie_mystery: audie,
  audie_thriller: audie,
  audie_romance: audie,
  audie_history: audie,
}

/** The award's own icon, or a trophy or ribbon for one not drawn yet. */
export function awardIcon(awardId: DiscoverAwardId | null | undefined, result: DiscoverAwardMention['result'] = 'winner'): Component {
  return (awardId && icons[awardId]) || (result === 'winner' ? Trophy : Award)
}
