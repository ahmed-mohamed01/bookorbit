import { asRecord } from '../providers/discover-source';
import type { WebResult } from '../web/web-search.client';

/** Base-36 ids: new comment ids are 13 characters and grow over time. */
export const REDDIT_ID = /^[a-z0-9]{1,16}$/;
export const SUBREDDIT_NAME = /^[a-z0-9_]{2,21}$/i;
const REDDIT_HOSTS = new Set(['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com', 'np.reddit.com', 'm.reddit.com']);
const MAX_DEPTH = 4;
const MAX_COMMENT_NODES = 500;
const MAX_COMMENTS = 100;

export interface RedditThread {
  id: string;
  title: string;
  body: string;
  score: number;
  subreddit: string;
  createdAt: number;
  /** Comments the listing reports, when it does. */
  commentCount?: number;
}

export interface RedditComment {
  id: string;
  body: string;
  score: number;
}

export function redditPreview(result: WebResult): RedditThread | null {
  const url = URL.parse(result.url);
  if (!url || !['http:', 'https:'].includes(url.protocol) || !REDDIT_HOSTS.has(url.hostname) || url.username || url.password || url.port) {
    return null;
  }
  const [, prefix, subreddit, kind, id] = url.pathname.split('/');
  if (prefix !== 'r' || kind !== 'comments' || !SUBREDDIT_NAME.test(subreddit ?? '') || !REDDIT_ID.test(id ?? '')) return null;
  return { id, subreddit, title: result.title.slice(0, 300), body: result.snippet?.slice(0, 500) ?? '', score: 0, createdAt: 0 };
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function readRedditPost(value: unknown, options?: { allowSticky?: boolean; maxText?: number }): RedditThread | null {
  const post = asRecord(value);
  if (!post || typeof post.id !== 'string' || !REDDIT_ID.test(post.id) || post.over_18 === true || (!options?.allowSticky && post.stickied === true))
    return null;
  if (typeof post.title !== 'string' || typeof post.subreddit !== 'string' || !SUBREDDIT_NAME.test(post.subreddit)) return null;
  return {
    id: post.id,
    title: post.title.slice(0, 300),
    body: typeof post.text === 'string' ? post.text.slice(0, options?.maxText ?? 1_500) : '',
    score: finiteNumber(post.upvotes),
    subreddit: post.subreddit,
    createdAt: finiteNumber(finiteNumber(post.created_utc) * 1_000),
    ...(['num_comments', 'comments', 'comment_count'].some((key) => typeof post[key] === 'number')
      ? { commentCount: finiteNumber(post.num_comments ?? post.comments ?? post.comment_count) }
      : {}),
  };
}

export function readRedditComments(children: unknown, limit: number, accept?: (data: Record<string, unknown>) => boolean): RedditComment[] {
  if (limit <= 0) return [];
  const comments = new Map<string, RedditComment>();
  let visited = 0;
  function walk(nodes: unknown, depth: number): void {
    if (!Array.isArray(nodes) || depth > MAX_DEPTH) return;
    for (const node of nodes) {
      if (visited >= MAX_COMMENT_NODES || comments.size >= MAX_COMMENTS) return;
      visited += 1;
      const item = asRecord(node);
      const data = asRecord(item?.data);
      if (item?.kind !== 't1' || !data) continue;
      const { id, body, score, stickied, distinguished } = data;
      if (
        typeof id === 'string' &&
        REDDIT_ID.test(id) &&
        typeof body === 'string' &&
        !stickied &&
        distinguished !== 'moderator' &&
        distinguished !== 'admin' &&
        (!accept || accept(data))
      ) {
        const text = body.slice(0, 500).trim();
        if (text && text !== '[deleted]' && text !== '[removed]' && !comments.has(id)) {
          comments.set(id, { id, body: text, score: finiteNumber(score) });
        }
      }
      const replies = asRecord(data.replies);
      if (replies?.kind === 'Listing') walk(asRecord(replies.data)?.children, depth + 1);
    }
  }
  walk(children, 0);
  return [...comments.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
