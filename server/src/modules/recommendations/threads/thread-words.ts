import { setTimeout } from 'node:timers/promises';

import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import type { DiscoverCache } from '../discover-cache';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import { storable } from '../feel/reader-reviews';
import { commentTurns } from './comment-turns';
import type { RedditComment, RedditThread } from './reddit-data';

const THREAD_WORDS = 'thread-words';
const WRITE_LEASE = 'reddit-write-lease';
const WRITE_LEASE_MS = 10_000;
const MAX_COMMENTS = 15;
const MAX_COMMENTS_PER_THREAD = 6;
const MAX_CHARACTERS = 1_000;
const MAX_TITLE_CHARACTERS = 300;
/** Reddit's own spoiler marks. A comment cut short can lack the end mark. */
const SPOILER = /(?:>|&gt;)![\s\S]*?(?:!(?:<|&lt;)|$)/g;

/** The thread a comment was read in. */
export type CommentThread = Pick<RedditThread, 'id' | 'title' | 'subreddit' | 'score'>;

export interface NamedComment extends RedditComment {
  thread?: CommentThread;
  /** Null records a mixed opinion. */
  says?: 'recommend' | 'warn' | null;
}

export interface ThreadWords {
  id: string;
  text: string;
  score: number;
  thread?: CommentThread;
  /** Null is mixed. Older saved comments can omit the label. */
  says?: NamedComment['says'];
}

interface SavedThreadWords {
  comments: ThreadWords[];
}

type WriteLeases = Pick<DiscoverStoreRepository, 'claimLease' | 'releaseLease'>;
type WordWriter = Pick<DiscoverCache, 'getMany' | 'setMany'> & Partial<WriteLeases>;

/** Protects read-modify-write cache rows shared by the Reddit workers. */
export async function withRedditWriteLease<T>(cache: Partial<WriteLeases>, key: string, change: () => Promise<T>): Promise<T> {
  if (!cache.claimLease || !cache.releaseLease) return change();

  const deadline = Date.now() + WRITE_LEASE_MS * 2;
  do {
    const now = new Date();
    const until = new Date(now.getTime() + WRITE_LEASE_MS);
    if (await cache.claimLease('feel', WRITE_LEASE, key, now, until)) {
      try {
        return await change();
      } finally {
        await cache.releaseLease('feel', WRITE_LEASE, key, until, new Date());
      }
    }
    await setTimeout(100);
  } while (Date.now() < deadline);
  throw new Error('The Reddit cache row is busy');
}

/** Adds threads' comments, by the work key of each book they name, to the comments already saved. */
export async function addThreadWords(cache: WordWriter, named: ReadonlyMap<string, NamedComment[]>): Promise<void> {
  const found = new Map([...named].map(([key, comments]) => [key, comments.flatMap(threadWords)] as const).filter(([, words]) => words.length));
  await mergeThreadWords(cache, found);
}

export async function copyThreadWords(cache: WordWriter, source: string, target: string, ids: readonly string[]): Promise<void> {
  if (source === target || !ids.length) return;
  const saved = await savedThreadWordsOf(cache, [source, target]);
  const wanted = new Set(ids);
  const alreadySaved = new Set(saved.get(target)?.map(({ id }) => id));
  const found = saved.get(source)?.filter(({ id }) => wanted.has(id) && !alreadySaved.has(id)) ?? [];
  await mergeThreadWords(cache, new Map([[target, found]]), true);
}

async function mergeThreadWords(cache: WordWriter, found: ReadonlyMap<string, ThreadWords[]>, preserveExisting = false): Promise<void> {
  if (![...found.values()].some((words) => words.length)) return;
  await withRedditWriteLease(cache, THREAD_WORDS, async () => {
    const saved = await savedThreadWordsOf(cache, [...found.keys()]);
    const merged = [...found].map(([key, words]): [string, SavedThreadWords] => {
      const byId = new Map((saved.get(key) ?? []).map((comment) => [comment.id, comment]));
      for (const word of words) {
        const previous = byId.get(word.id);
        if (preserveExisting && previous) continue;
        byId.set(word.id, { ...previous, ...word });
      }
      const groups = new Map<string | undefined, ThreadWords[]>();
      for (const word of [...byId.values()].sort((a, b) => b.score - a.score)) {
        const id = word.thread?.id;
        const group = groups.get(id) ?? [];
        if (!groups.has(id)) groups.set(id, group);
        if (group.length < MAX_COMMENTS_PER_THREAD) group.push(word);
      }
      return [key, { comments: [...commentTurns([...groups.values()])].slice(0, MAX_COMMENTS) }];
    });
    await cache.setMany('feel', THREAD_WORDS, new Map(merged));
  });
}

export async function savedThreadWords(cache: Pick<DiscoverCache, 'get'>, key: string): Promise<ThreadWords[]> {
  return (await cache.get<SavedThreadWords>('feel', THREAD_WORDS, key))?.comments ?? [];
}

export async function savedThreadWordsOf(cache: Pick<DiscoverCache, 'getMany'>, keys: string[]): Promise<Map<string, ThreadWords[]>> {
  const saved = await cache.getMany<SavedThreadWords>('feel', THREAD_WORDS, keys);
  return new Map([...saved].map(([key, { comments }]) => [key, comments]));
}

function threadWords({ id, body, score, thread, says }: NamedComment): ThreadWords[] {
  const text = plain(body, MAX_CHARACTERS);
  if (!text) return [];
  return [
    {
      id,
      text,
      score,
      ...(thread
        ? { thread: { id: thread.id, title: plain(thread.title, MAX_TITLE_CHARACTERS), subreddit: thread.subreddit, score: thread.score } }
        : {}),
      ...(says === undefined ? {} : { says }),
    },
  ];
}

function plain(written: string, length: number): string {
  return storable(htmlToPlainText(written.replace(SPOILER, ' ')).slice(0, length)).trim();
}
