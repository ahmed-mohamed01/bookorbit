import type { DiscoverSignal } from '@bookorbit/types';
import { unmatchedAwardItem } from '../awards/award-matcher.service';
import type { AwardMentionsService, MentionLookup } from '../awards/award-mentions.service';
import { withEarlierDetails } from '../awards/award-year';
import { AWARDS } from '../awards/award.config';
import { HIGHLY_RECOMMENDED_MIN_SOURCES } from '../discover.constants';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import { GOODREADS_CLUBS } from '../lists/book-clubs';
import type { ListSource } from '../lists/list-book';
import { linkedListSignal, listYear } from '../lists/list-link';
import { rawItem } from '../lists/list-ranking';
import type { ListStoreRepository, StoredList } from '../lists/list-store.repository';
import { coverJudged } from '../pipeline/cover-check';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { sameWork, workKey, workTitleParts, type WorkRef } from '../pipeline/work-identity';
import { normalizeWebSettings, WEB_SETTINGS_KEY, type WebListsSettings } from '../web/web-lists.settings';
import type { BrowseHeaderDraft } from './browse-header';
import { isColliderUrl } from '../web/collider';
import { LIST_IDENTITY_PARTS } from '../picking/picking-constants';

const listSources = new Map<ListSource, { name: string; order: number }>([
  ['npr', { name: 'NPR', order: 0 }],
  ['goodreads_choice', { name: 'Goodreads Choice', order: 1 }],
  ['guardian', { name: 'Guardian', order: 2 }],
  ['hardcover', { name: 'Hardcover', order: 3 }],
]);
const awardNames = new Map(AWARDS.map(({ id, shortTitle, category, source }) => [id, source ? `${shortTitle} ${category}` : shortTitle]));
const awardSources = new Map(AWARDS.map(({ id, source }) => [id, source ?? id]));

interface SourceMention {
  label: string;
  strength: number;
  year: number;
  order: number;
  signal?: DiscoverSignal;
}

interface RecommendedWork {
  item: BuiltItem;
  variants: WorkRef[];
  sources: Map<string, SourceMention>;
  newest: number;
}

function exactKey({ title, authors }: WorkRef): string {
  return JSON.stringify([title, authors]);
}

function compareMentions(a: SourceMention, b: SourceMention): number {
  return b.strength - a.strength || b.year - a.year || a.order - b.order || a.label.localeCompare(b.label);
}

function addMention(work: RecommendedWork, source: string, mention: SourceMention): void {
  work.newest = Math.max(work.newest, mention.year);
  const previous = work.sources.get(source);
  if (!previous || compareMentions(mention, previous) < 0) work.sources.set(source, mention);
}

function rankWorks(lists: StoredList[], mentions: MentionLookup, min: number): RecommendedWork[] {
  const works: RecommendedWork[] = [];
  const byTitle = new Map<string, Set<RecommendedWork>>();
  const byVariant = new Map<string, RecommendedWork>();

  function findWork(work: WorkRef, item: BuiltItem): RecommendedWork {
    const variantKey = exactKey(work);
    const known = byVariant.get(variantKey);
    if (known) {
      if (!known.item.audibleId && item.audibleId) known.item = item;
      return known;
    }

    const { full, main } = workTitleParts(work.title);
    const titles = new Set([full, main]);
    const candidates = new Set([...titles].flatMap((title) => [...(byTitle.get(title) ?? [])]));
    // A bare title can match two different numbered volumes, so check every variant before grouping it.
    let group = [...candidates].find((candidate) => candidate.variants.every((variant) => sameWork(variant, work)));
    if (!group) {
      group = { item, variants: [], sources: new Map(), newest: 0 };
      works.push(group);
    }
    if (!group.item.audibleId && item.audibleId) group.item = item;

    group.variants.push(work);
    byVariant.set(variantKey, group);
    for (const title of titles) {
      const matches = byTitle.get(title);
      if (matches) matches.add(group);
      else byTitle.set(title, new Set([group]));
    }
    return group;
  }

  for (const list of lists) {
    const source = listSources.get(list.source);
    if (!source) continue;
    const publishedYear = listYear(list);
    const year = publishedYear !== null && Number.isFinite(publishedYear) ? publishedYear : 0;
    const label = year ? `${source.name} ${year}` : source.name;
    for (const [index, book] of list.books.entries()) {
      addMention(findWork(book, rawItem(list, book, index)), list.source, {
        label,
        strength: 0,
        year,
        order: source.order,
        signal: linkedListSignal(list.listId, list.title, publishedYear, book.result ?? null, 0),
      });
    }
  }

  for (const book of mentions.books) {
    findWork(book, { ...unmatchedAwardItem(book), audibleId: book.audibleId ?? null });
  }

  for (const work of works) {
    for (const variant of work.variants) {
      for (const { awardId, year, result } of mentions(variant)) {
        const name = awardNames.get(awardId);
        if (name)
          addMention(work, awardSources.get(awardId) ?? awardId, {
            label: `${name} ${result} ${year}`,
            strength: result === 'winner' ? 2 : 1,
            year,
            order: 0,
          });
      }
    }
  }

  return works
    .filter(({ sources }) => sources.size >= min)
    .sort((a, b) => b.sources.size - a.sources.size || b.newest - a.newest || workKey(a.item).localeCompare(workKey(b.item)));
}

/**
 * What names a book, in the order Highly recommended shows it: every award body once and every list source once. A book
 * can be asked for under several names, as awards go to later volumes too.
 */
export function recommendedSources(lists: StoredList[], mentions: MentionLookup): (works: readonly WorkRef[]) => string[] {
  const byTitle = new Map<string, Set<RecommendedWork>>();
  for (const work of rankWorks(lists, mentions, 1)) {
    for (const variant of work.variants) {
      const { full, main } = workTitleParts(variant.title);
      for (const title of [full, main]) byTitle.set(title, (byTitle.get(title) ?? new Set()).add(work));
    }
  }
  return (works) => {
    const found = new Map<string, SourceMention>();
    for (const work of works) {
      const { full, main } = workTitleParts(work.title);
      for (const near of new Set([full, main].flatMap((title) => [...(byTitle.get(title) ?? [])]))) {
        if (!near.variants.some((variant) => sameWork(variant, work))) continue;
        for (const [source, mention] of near.sources) {
          const known = found.get(source);
          if (!known || compareMentions(mention, known) < 0) found.set(source, mention);
        }
      }
    }
    return [...found.values()].sort(compareMentions).map(({ label }) => label);
  };
}

/** The community lists that the public browse read leaves out. */
export async function savedCommunityLists(
  store: Pick<ListStoreRepository, 'forEvaluation' | 'goodreadsEnabled'>,
  settings: Pick<DiscoverStoreRepository, 'get'>,
  now: Date,
): Promise<StoredList[]> {
  const [lists, goodreads, saved] = await Promise.all([
    store.forEvaluation(),
    store.goodreadsEnabled(now),
    settings.get<Partial<WebListsSettings>>(...WEB_SETTINGS_KEY),
  ]);
  const { enabled: web, collider } = normalizeWebSettings(saved);
  return lists.filter(({ source, listId, url }) => {
    // Reddit lists are saved as web lists but come from public threads, and the web lists switch is not theirs.
    if (listSources.has(source) || (source === 'web' && !web && !listId.startsWith('reddit:'))) return false;
    if (source === 'web' && !collider && isColliderUrl(url)) return false;
    if (goodreads) return true;
    if (source === 'goodreads_shelf' || source === 'goodreads_similar') return false;
    return source !== 'book_clubs' || !GOODREADS_CLUBS.some(({ id }) => listId.startsWith(`club:${id}:`));
  });
}

export function communityListSources(lists: readonly StoredList[]): (works: readonly WorkRef[]) => number {
  const byTitle = new Map<string, { book: WorkRef; key: string }[]>();
  for (const { listId, source, url, books } of lists) {
    if (listSources.has(source)) continue;
    // Collider posts several lists a day, so all of them together are one opinion.
    const key = isColliderUrl(url) ? 'collider' : listId.split(':', LIST_IDENTITY_PARTS).join(':');
    for (const book of books) {
      const { full, main } = workTitleParts(book.title);
      for (const title of new Set([full, main])) {
        const entries = byTitle.get(title) ?? [];
        entries.push({ book, key });
        byTitle.set(title, entries);
      }
    }
  }
  return (works) => {
    const found = new Set<string>();
    for (const work of works) {
      const { full, main } = workTitleParts(work.title);
      for (const title of new Set([full, main])) {
        for (const { book, key } of byTitle.get(title) ?? []) {
          if (!found.has(key) && sameWork(book, work)) found.add(key);
        }
      }
    }
    return found.size;
  };
}

function recommendedHeader(works: RecommendedWork[]): BrowseHeaderDraft {
  return {
    id: 'highly_recommended',
    kind: 'highly_recommended',
    source: 'top_picks',
    title: 'Highly recommended',
    year: null,
    items: works.map(({ item, sources }) => {
      const ordered = [...sources.values()].sort(compareMentions);
      const lists = ordered.flatMap(({ signal }) => (signal?.kind === 'list' ? [signal] : []));
      return {
        ...item,
        sources: ordered.map(({ label }) => label),
        ...(lists.length ? { signals: lists.map((signal) => ({ ...signal, otherListCount: lists.length - 1 })) } : {}),
      };
    }),
  };
}

export function highlyRecommended(lists: StoredList[], mentions: MentionLookup, min = HIGHLY_RECOMMENDED_MIN_SOURCES): BrowseHeaderDraft {
  return recommendedHeader(rankWorks(lists, mentions, min));
}

/**
 * The award index holds only titles, authors and results, so a book known from awards alone has no cover. What its award
 * years saved about it is read for the ranked works only, and fills whatever its list left out.
 */
export async function detailedHighlyRecommended(lists: StoredList[], awards: Pick<AwardMentionsService, 'lookup' | 'details'>) {
  const works = rankWorks(lists, await awards.lookup(), HIGHLY_RECOMMENDED_MIN_SOURCES);
  const incomplete = works.filter(({ item }) => !item.coverUrl || !item.description || !item.year);
  if (!incomplete.length) return recommendedHeader(works);

  const byVariant = new Map(incomplete.flatMap((work) => work.variants.map((variant) => [exactKey(variant), work] as const)));
  const saved = await awards.details([...new Set(incomplete.flatMap(({ variants }) => variants.map(({ title }) => title)))]);
  // One award year may have judged a cover a placeholder that another still holds unchecked.
  const rejected = new Map<RecommendedWork, Set<string>>();
  for (const { item, rejectedCovers = [] } of saved) {
    const work = byVariant.get(exactKey(item));
    if (work) rejected.set(work, new Set([...(rejected.get(work) ?? []), ...rejectedCovers]));
  }
  // A cover judged real wins over one still waiting for its check.
  for (const { item, coverChecked } of saved.toSorted((a, b) => Number(coverJudged(b)) - Number(coverJudged(a)))) {
    const work = byVariant.get(exactKey(item));
    if (!work) continue;
    // Opinions are saved by Audible ID, and the warm-up fetches them for this row without one, so a new ID would lose them.
    const { audibleId } = work.item;
    const usable = item.coverUrl && rejected.get(work)?.has(item.coverUrl) ? { ...item, coverUrl: null } : item;
    work.item = { ...withEarlierDetails(work.item, usable, coverJudged({ coverChecked })), audibleId };
  }
  return recommendedHeader(works);
}
