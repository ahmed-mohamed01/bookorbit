import type { DiscoverArticleBook, DiscoverWebArticle } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import type { RecommendationsService } from '../discover.service';
import type { DismissedWork } from '../pipeline/dismissed-work';
import { articleAuthors, type WebArticle } from '../web/web-article';

function articleWork({ title, author, series }: DiscoverArticleBook): DismissedWork {
  return { title, authors: articleAuthors(author), seriesName: series };
}

export function articleForDisplay(article: WebArticle): DiscoverWebArticle {
  const seen = new Set<string>();
  const entries = article.entries.flatMap((entry, position): DiscoverWebArticle['entries'] => {
    if ('key' in entry) {
      if (seen.has(entry.key)) return [];
      seen.add(entry.key);
      return [{ position, workKey: entry.key }];
    }
    const { title, author, series } = entry;
    return [{ position, title, author, series }];
  });
  const duplicates = article.entries.length - entries.length;
  return { entries, shown: entries.length, named: article.count === null ? null : article.count - duplicates };
}

function visibleArticle(article: DiscoverWebArticle, matched: ReadonlySet<string>, unmatched: ReadonlySet<number>): DiscoverWebArticle {
  const entries = article.entries.filter((entry) => ('workKey' in entry ? matched.has(entry.workKey) : unmatched.has(entry.position)));
  const hidden = article.entries.length - entries.length;
  return { entries, shown: entries.length, named: article.named === null ? null : Math.max(0, article.named - hidden) };
}

export async function articlesForReader(
  lists: { id: string; article: DiscoverWebArticle; matched: ReadonlySet<string> }[],
  dismissal: (work: DismissedWork) => boolean,
  user: RequestUser,
  discover: Pick<RecommendationsService, 'visibleArticleWorks'>,
): Promise<Map<string, DiscoverWebArticle>> {
  const works = lists.flatMap(({ id, article }) =>
    article.entries.flatMap((entry) => {
      if ('workKey' in entry) return [];
      const work = { ...articleWork(entry), id, position: entry.position, audibleId: null };
      return dismissal(work) ? [] : [work];
    }),
  );
  const visible = works.length ? await discover.visibleArticleWorks(works, user) : [];
  const positions = new Map<string, Set<number>>();
  for (const { id, position } of visible) {
    let kept = positions.get(id);
    if (!kept) positions.set(id, (kept = new Set()));
    kept.add(position);
  }
  return new Map(lists.map(({ id, article, matched }) => [id, visibleArticle(article, matched, positions.get(id) ?? new Set())]));
}
