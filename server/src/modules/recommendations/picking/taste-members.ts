import { authorToken, sameWork, workKey, type WorkRef } from '../pipeline/work-identity';
import { sameSeries } from '../tastes/taste-books';
import type { TasteWork } from '../tastes/taste-identity';
import { OTHER_TASTE_SHARE } from './picking-constants';

type AskedWork = WorkRef & { seriesName?: string | null };

type OwnWork = Pick<TasteWork, 'key' | 'title' | 'authors' | 'seriesName'>;

/** Which tastes hold a book of the reader's, as core or second place, or another volume of its series. */
export class TasteMembers {
  private readonly byKey = new Map<string, Set<number>>();
  private readonly byAuthor = new Map<string, { work: OwnWork; taste: number }[]>();
  private readonly found = new Map<string, ReadonlySet<number>>();
  private readonly liked?: TasteMembers;

  /** Tastes are known by their place in the list. `liked` holds every book the reader liked, in a taste or not. */
  constructor(tastes: readonly { core: readonly OwnWork[]; also: readonly OwnWork[] }[], liked?: readonly OwnWork[]) {
    if (liked) this.liked = new TasteMembers([{ core: liked, also: [] }]);
    for (const [taste, { core, also }] of tastes.entries()) {
      for (const work of [...core, ...also]) {
        this.byKey.set(work.key, (this.byKey.get(work.key) ?? new Set()).add(taste));
        for (const author of new Set(work.authors.map(authorToken).filter(Boolean))) {
          this.byAuthor.set(author, [...(this.byAuthor.get(author) ?? []), { work, taste }]);
        }
      }
    }
  }

  /** How much a link from this book counts in a taste: in full from one of its own, less from another the reader liked. */
  shareIn(work: AskedWork, taste: number): number {
    if (this.of(work).has(taste)) return 1;
    return this.of(work).size || this.liked?.of(work).size ? OTHER_TASTE_SHARE : 0;
  }

  of(work: AskedWork): ReadonlySet<number> {
    const id = `${workKey(work)}\n${work.seriesName ?? ''}`;
    const known = this.found.get(id);
    if (known) return known;
    const tastes = new Set(this.byKey.get(workKey(work)));
    const series = { seriesName: work.seriesName ?? null, authors: work.authors };
    for (const author of new Set(work.authors.map(authorToken).filter(Boolean))) {
      for (const { work: own, taste } of this.byAuthor.get(author) ?? []) {
        if (!tastes.has(taste) && (sameWork(own, work) || sameSeries(own, series))) tastes.add(taste);
      }
    }
    this.found.set(id, tastes);
    return tastes;
  }
}
