import type { DiscoverMood } from '@bookorbit/types';

import { BECAUSE_POSITION_LIMIT, MAX_PICKS_PER_SECTION, MIN_BECAUSE_PICKS, MIN_FOR_YOU_PICKS } from '../discover.constants';
import type { LaneFit } from '../pipeline/genre-lane';
import { primarySeries } from '../pipeline/pick-filter';
import {
  buildItem,
  comparePicks,
  FOR_YOU_TITLE,
  isLighter,
  lighterRow,
  rankPick,
  seriesRow,
  varyByFeel,
  voteValue,
  withinAuthorCap,
  type BuiltItem,
  type BuiltSection,
  type Pick,
  type SeedList,
  type SeedWork,
} from '../pipeline/pick-scoring';
import { seedVoices } from '../pipeline/seed-voices';
import { seriesToken, shownTitle, shownWorkKey, workKey, type WorkRef } from '../pipeline/work-identity';
import { shortTitle } from '../tastes/match-text';
import type { SavedTaste, TasteWork } from '../tastes/taste-identity';
import { closestLately, type LatelyItem } from './lately';
import { MAX_OUTSIDE_PICKS, MIN_SOURCES } from './picking-constants';
import type { TasteJudge } from './taste-judge';
import type { TasteMembers } from './taste-members';
import {
  isPoorlyReceived,
  isReaderLink,
  placed,
  praisePart,
  scoredBy,
  withReviewScore,
  type AuthorPenalty,
  type JudgedPick,
  type PlacedPick,
} from './taste-placing';
import type { RatingBar } from './taste-rating-bar';
import { MIN_TASTE_PICKS, OUTSIDE_USUAL_ID, TASTE_HIGHLY_ID, TASTE_ROW_PREFIX } from './taste-row-ids';

export interface TasteRowsInput {
  judged: readonly JudgedPick[];
  judge: TasteJudge;
  members: TasteMembers;
  ratingBars?: readonly (RatingBar | undefined)[];
  lists: SeedList[];
  /** The books a "Next after" row may follow, as the judge was given them. */
  recent: readonly SeedList[];
  lanes: LaneFit;
  moods: (work: WorkRef) => DiscoverMood[];
  series: BuiltItem[];
  authorPenalty: AuthorPenalty;
  /** A book just dismissed is a candidate for as long as that can be undone, but takes no place in a row. */
  dismissed: (work: WorkRef & { seriesName?: string | null }) => boolean;
}

export interface TasteRows {
  sections: BuiltSection[];
  /** Every pick that suits a shown taste, scored for its best one. */
  picks: Pick[];
  lately?: BuiltItem[];
}

export function tasteRows(input: TasteRowsInput): TasteRows {
  const { judge, members, lists, authorPenalty, ratingBars } = input;
  const judged = input.judged.filter(({ pick: { title } }) => !input.dismissed({ ...title, seriesName: primarySeries(title)?.name }));
  const inTastes = judged.flatMap((one) => placed(one, judge, members, authorPenalty, ratingBars) ?? []).sort((a, b) => comparePicks(a.pick, b.pick));
  const voices = seedVoices(lists);
  const byRank = new Map(lists.map((list) => [list.seed.rank, list]));
  const item = (pick: Pick, source?: SeedList): LatelyItem => {
    const ranked = rankPick(pick, voices);
    return {
      ...buildItem(ranked, source ?? (ranked.strongest && byRank.get(ranked.strongest.seed.rank)), input.lanes, byRank),
      latelyScore: pick.score,
    };
  };

  const byTaste = judge.tastes.map((_, taste) => inTastes.filter((one) => one.taste === taste));
  // Set aside first, or the rows across all tastes would take the few books a taste has.
  const kept = new Set(judge.tastes.flatMap(({ taste }, index) => (taste.hidden ? [] : keptKeys(byTaste[index]))));
  const isFree = ({ pick }: JudgedPick) => !kept.has(shownWorkKey(pick.title));
  const forYou = pickedForYou(byTaste.map((own) => own.filter(isFree)));
  const used = new Set(forYou.map(({ pick }) => shownWorkKey(pick.title)));
  const unused = ({ pick }: JudgedPick) => !used.has(shownWorkKey(pick.title));

  const next = nextAfter(
    input,
    judged.filter((one) => unused(one) && isFree(one)),
    item,
  );
  const highly = judged
    .filter((one) => unused(one) && one.sources.length >= MIN_SOURCES)
    .flatMap((one) => {
      const over = judge.over(one.judgement);
      const place = over === null ? null : placed(one, judge, members, authorPenalty);
      return place ? [{ ...place, over: over! }] : [];
    })
    .sort((a, b) => b.over - a.over || b.sources.length - a.sources.length || comparePicks(a.pick, b.pick))
    .slice(0, MAX_PICKS_PER_SECTION);
  for (const { workKey } of next?.items ?? []) used.add(workKey);
  const lighter = inTastes.filter((one) => unused(one) && isLighter(input.moods(one.pick.title))).slice(0, MAX_PICKS_PER_SECTION);

  const rows = judge.tastes.flatMap(({ taste }, index): BuiltSection[] => {
    const own = byTaste[index].filter(unused).slice(0, MAX_PICKS_PER_SECTION);
    if (taste.hidden || own.length < MIN_TASTE_PICKS) return [];
    return [{ id: `${TASTE_ROW_PREFIX}${taste.id}`, kind: 'genre', ...rowName(taste), items: rankedInRow(own).map(({ pick }) => item(pick)) }];
  });
  const outside = outsideUsual(judged, judge, voices);

  const sections: (BuiltSection | undefined)[] = [
    forYou.length
      ? {
          id: 'for_you',
          kind: 'for_you',
          title: FOR_YOU_TITLE,
          subtitle: 'The best matches from each of your tastes',
          items: orderForYou(forYou).map(({ pick, taste }) => ({ ...item(pick), latelyTaste: taste })),
        }
      : undefined,
    highly.length
      ? {
          id: TASTE_HIGHLY_ID,
          kind: 'genre',
          title: 'Highly recommended for you',
          subtitle: 'Praised widely, and close to what you like',
          items: rankedInRow(highly, (a, b) => b.over - a.over || b.sources.length - a.sources.length).map(({ pick, sources }) => ({
            ...item(pick),
            sources,
          })),
        }
      : undefined,
    next,
    ...rows,
    outside.length
      ? {
          id: OUTSIDE_USUAL_ID,
          kind: 'genre',
          title: 'Outside your usual',
          subtitle: 'Widely praised, unlike what you read',
          items: outside.map(({ pick, sources }) => ({ ...item(pick), sources })),
        }
      : undefined,
    lighterRow(rankedInRow(lighter).map(({ pick }) => item(pick))),
    seriesRow(input.series),
  ];
  const lately = inTastes[0]?.judgement.lately;
  const relevant = lately && closestLately(inTastes, ({ judgement }) => judgement.lately ?? [], lately.length);
  return {
    sections: sections.filter((section) => section !== undefined),
    picks: rankedInRow(inTastes).map(({ pick }) => pick),
    ...(relevant?.length && { lately: relevant.map(({ item: placed }) => item(placed.pick)) }),
  };
}

// Keep the same cutoffs and slots as the original rows, then apply the score within the selected books.
function rankedInRow<T extends { pick: Pick; bonus?: number }>(own: T[], first?: (a: T, b: T) => number): T[] {
  if (!own.some(({ bonus }) => bonus)) return own;
  return own
    .map((one) => ({ ...one, pick: withReviewScore(one.pick, one.bonus) }))
    .sort((a, b) => (first?.(a, b) ?? 0) || comparePicks(a.pick, b.pick));
}

function orderForYou(own: PlacedPick[]): PlacedPick[] {
  if (!own.some(({ bonus }) => bonus)) return own;
  const ranks = new Map<number, PlacedPick[]>();
  for (const one of own) {
    const taste = ranks.get(one.taste) ?? [];
    taste.push(one);
    ranks.set(one.taste, taste);
  }
  for (const [taste, placed] of ranks) ranks.set(taste, rankedInRow(placed));
  return own.map(({ taste }) => ranks.get(taste)!.shift()!);
}

/** The last books of a taste, as many as its row needs at the least, so its best are free for the rows above. None when it cannot have a row. */
function keptKeys(own: readonly PlacedPick[]): string[] {
  const keys = [...new Set(own.map(({ pick }) => shownWorkKey(pick.title)))];
  return keys.length < MIN_TASTE_PICKS ? [] : keys.slice(-MIN_TASTE_PICKS);
}

/** The best of each taste in turn, so one taste cannot fill the row. */
function pickedForYou(byTaste: readonly PlacedPick[][]): PlacedPick[] {
  const chosen: PlacedPick[] = [];
  const authors = new Map<string, number>();
  const seen = new Set<string>();
  const waiting = byTaste.map((own) => [...own]);
  const fresh = ({ pick: { title } }: PlacedPick) => {
    const series = primarySeries(title);
    const marks = [`w:${shownWorkKey(title)}`, ...(series ? [`s:${seriesToken(series.name)}`, ...(series.asin ? [`a:${series.asin}`] : [])] : [])];
    if (marks.some((mark) => seen.has(mark)) || !withinAuthorCap(title, authors)) return false;
    for (const mark of marks) seen.add(mark);
    return true;
  };
  while (chosen.length < MAX_PICKS_PER_SECTION && waiting.some((own) => own.length)) {
    for (const own of waiting) {
      if (chosen.length === MAX_PICKS_PER_SECTION) break;
      let next = own.shift();
      while (next && !fresh(next)) next = own.shift();
      if (next) chosen.push(next);
    }
  }
  return chosen.length >= MIN_FOR_YOU_PICKS ? chosen : [];
}

/** Books readers of a book just finished went on to, that suit it or its taste. */
function nextAfter(
  { judge, members, recent, authorPenalty }: TasteRowsInput,
  judged: readonly JudgedPick[],
  item: (pick: Pick, source: SeedList) => BuiltItem,
): BuiltSection | undefined {
  for (const [index, source] of recent.entries()) {
    const { seed, match } = source;
    const own = [...members.of(seed)];
    const dismissedBy = judge.dismissedAuthors(own);
    const shown = own.filter((taste) => !judge.tastes[taste].taste.hidden);
    if (seed.lukewarm || (own.length && !shown.length)) continue;
    const found = judged.flatMap((one) => {
      const { pick, judgement } = one;
      const strength = Math.max(
        -Infinity,
        ...pick.votes
          .filter((vote) => isReaderLink(vote) && vote.seed.rank === seed.rank && vote.position < BECAUSE_POSITION_LIMIT)
          .map((vote) => voteValue(vote)),
      );
      if (strength === -Infinity || isPoorlyReceived(pick)) return [];
      const fits = [
        ...(judge.passesRecent(judgement, index) ? [judgement.recentFits[index]!] : []),
        ...shown.filter((taste) => judge.passes(judgement, taste)).map((taste) => judgement.fits[taste]! + judgement.pulls[taste]),
      ];
      if (!fits.length) return [];
      const shareOf = (work: WorkRef) => (work === seed ? 1 : Math.max(0, ...shown.map((taste) => members.shareIn(work, taste))));
      const scored = scoredBy(
        pick,
        Math.max(...fits),
        judge.dislikedIn(judgement, own),
        shareOf,
        (title) => authorPenalty(title, dismissedBy),
        praisePart(one),
      );
      return [{ pick: scored, strength, bonus: shown.some((taste) => judge.passes(judgement, taste)) ? one.bonus : undefined }];
    });
    const authors = new Map<string, number>();
    const selected = found
      .sort((a, b) => b.strength - a.strength || comparePicks(a.pick, b.pick))
      .filter(({ pick }) => withinAuthorCap(pick.title, authors))
      .slice(0, MAX_PICKS_PER_SECTION);
    const items = rankedInRow(selected, (a, b) => b.strength - a.strength).map(({ pick }) => item(pick, source));
    if (items.length < MIN_BECAUSE_PICKS) continue;
    const title = shownTitle(match.title);
    return {
      id: `because:${workKey(seed)}`,
      kind: 'because_you_read',
      title: `Next after ${title}`,
      subtitle: `Where readers of ${title} went next, matched to your tastes`,
      seed: { title },
      items,
    };
  }
  return undefined;
}

/** Widely praised books that are clearly in none of the reader's tastes. They say nothing of the reader's books. */
function outsideUsual(judged: readonly JudgedPick[], judge: TasteJudge, voices: ReturnType<typeof seedVoices>): JudgedPick[] {
  const outside = judged.filter(
    ({ pick, judgement, sources }) => sources.length >= MIN_SOURCES && !isPoorlyReceived(pick) && judge.isOutside(judgement),
  );
  const most = Math.max(0, ...outside.map(({ sources }) => sources.length));
  const bare = new Map(
    outside.map((one) => {
      const score = (100 * (one.sources.length + one.pick.parts.rating)) / (most + 1);
      return [rankPick({ ...one.pick, votes: [], tier: undefined, feelMatch: undefined, score }, voices), one] as const;
    }),
  );
  return varyByFeel([...bare.keys()].sort(comparePicks), MAX_OUTSIDE_PICKS)
    .slice(0, MAX_OUTSIDE_PICKS)
    .map((pick) => ({ ...bare.get(pick)!, pick: { ...pick, parts: { ...pick.parts, similar: 0, genre: 0, feel: undefined } } }));
}

/** What a taste's row is called, and the reader's books its words name. */
function rowName({ name, namedFor, core }: SavedTaste): globalThis.Pick<BuiltSection, 'title' | 'subtitle' | 'names'> {
  const nearest = core.slice(0, 2);
  const titles = nearest.map(({ title }) => shortTitle(title)).join(' and ');
  const names = nearest.map(({ title, authors, audibleId }: TasteWork): SeedWork => ({ title, authors, audibleId }));
  if (core.length === 1 || namedFor === null || !name) return { title: `More like ${titles}`, names };
  return { title: name[0].toUpperCase() + name.slice(1), subtitle: `Like ${titles}`, names };
}
