import { authorToken, sameWork, workKey, type WorkRef } from './work-identity';

export type LikedWork = WorkRef & { workKey: string; seriesName: string | null; audibleId: string | null; createdAt: Date };

/** Tells whether a shown pick is a book the reader liked, by key or, as a dismissal does, by title and author. */
export function likedFilter(likes: (WorkRef & { workKey?: string })[]): (work: WorkRef & { workKey?: string }) => boolean {
  if (!likes.length) return () => false;
  const keys = new Set(likes.flatMap((like) => [workKey(like), ...(like.workKey ? [like.workKey] : [])]));
  const byAuthor = new Map<string, WorkRef[]>();
  for (const like of likes) {
    for (const token of new Set(like.authors.map(authorToken).filter(Boolean))) byAuthor.set(token, [...(byAuthor.get(token) ?? []), like]);
  }
  return (work) =>
    keys.has(workKey(work)) ||
    (!!work.workKey && keys.has(work.workKey)) ||
    work.authors.some((author) => byAuthor.get(authorToken(author))?.some((like) => sameWork(work, like)));
}
