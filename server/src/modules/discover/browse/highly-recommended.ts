import { unmatchedAwardItem } from '../awards/award-matcher.service';
import type { MentionLookup } from '../awards/award-mentions.service';
import { AWARDS } from '../awards/award.config';
import { HIGHLY_RECOMMENDED_MIN_SOURCES } from '../discover.constants';
import type { ListSource } from '../lists/list-book';
import { rawItem } from '../lists/list-ranking';
import type { StoredList } from '../lists/list-store.repository';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { sameWork, workKey, workTitleParts, type WorkRef } from '../pipeline/work-identity';
import type { BrowseHeaderDraft } from './browse-header';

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
}

interface RecommendedWork {
  item: BuiltItem;
  variants: WorkRef[];
  sources: Map<string, SourceMention>;
  newest: number;
}

function compareMentions(a: SourceMention, b: SourceMention): number {
  return b.strength - a.strength || b.year - a.year || a.order - b.order || a.label.localeCompare(b.label);
}

function addMention(work: RecommendedWork, source: string, mention: SourceMention): void {
  work.newest = Math.max(work.newest, mention.year);
  const previous = work.sources.get(source);
  if (!previous || compareMentions(mention, previous) < 0) work.sources.set(source, mention);
}

export function highlyRecommended(lists: StoredList[], mentions: MentionLookup, min = HIGHLY_RECOMMENDED_MIN_SOURCES): BrowseHeaderDraft {
  const works: RecommendedWork[] = [];
  const byTitle = new Map<string, Set<RecommendedWork>>();
  const byVariant = new Map<string, RecommendedWork>();

  function findWork(work: WorkRef, item: BuiltItem): RecommendedWork {
    const variantKey = JSON.stringify([work.title, work.authors]);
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
    const publishedYear = list.year ?? (list.publishedAt ? new Date(list.publishedAt).getUTCFullYear() : 0);
    const year = Number.isFinite(publishedYear) ? publishedYear : 0;
    const label = year ? `${source.name} ${year}` : source.name;
    for (const [index, book] of list.books.entries()) {
      addMention(findWork(book, rawItem(list, book, index)), list.source, { label, strength: 0, year, order: source.order });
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

  return {
    id: 'highly_recommended',
    kind: 'highly_recommended',
    source: 'top_picks',
    title: 'Highly recommended',
    year: null,
    items: works
      .filter(({ sources }) => sources.size >= min)
      .sort((a, b) => b.sources.size - a.sources.size || b.newest - a.newest || workKey(a.item).localeCompare(workKey(b.item)))
      .map(({ item, sources }) => ({ ...item, sources: [...sources.values()].sort(compareMentions).map(({ label }) => label) })),
  };
}
