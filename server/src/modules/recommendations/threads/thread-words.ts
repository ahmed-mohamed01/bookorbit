import { htmlToPlainText } from '../../../common/utils/html-to-text.utils';
import type { DiscoverCache } from '../discover-cache';
import { storable } from '../feel/reader-reviews';
import type { RedditComment, RedditThread } from './reddit-data';

const THREAD_WORDS = 'thread-words';
const MAX_COMMENTS = 6;
const MAX_CHARACTERS = 1_000;
const MAX_TITLE_CHARACTERS = 300;
/** Reddit's own spoiler marks. A comment cut short can lack the end mark. */
const SPOILER = /(?:>|&gt;)![\s\S]*?(?:!(?:<|&lt;)|$)/g;

/** The thread a comment was read in. */
export type CommentThread = Pick<RedditThread, 'id' | 'title' | 'subreddit' | 'score'>;

export interface NamedComment extends RedditComment {
  thread?: CommentThread;
  /** Whether it recommends this book or warns readers off it. */
  says?: 'recommend' | 'warn';
}

export interface ThreadWords {
  id: string;
  text: string;
  score: number;
  /** Absent, like `says`, from comments saved before their thread was kept. */
  thread?: CommentThread;
  says?: 'recommend' | 'warn';
}

interface SavedThreadWords {
  comments: ThreadWords[];
}

/** Adds one thread's comments, by the work key of the book they name, to those saved from other threads. */
export async function addThreadWords(cache: Pick<DiscoverCache, 'getMany' | 'setMany'>, named: ReadonlyMap<string, NamedComment[]>): Promise<void> {
  const found = new Map([...named].map(([key, comments]) => [key, comments.flatMap(threadWords)] as const).filter(([, words]) => words.length));
  if (!found.size) return;
  const saved = await savedThreadWordsOf(cache, [...found.keys()]);
  const merged = [...found].map(([key, words]): [string, SavedThreadWords] => {
    const byId = new Map((saved.get(key) ?? []).map((comment) => [comment.id, comment]));
    for (const word of words) byId.set(word.id, { ...byId.get(word.id), ...word });
    return [key, { comments: [...byId.values()].sort((a, b) => b.score - a.score).slice(0, MAX_COMMENTS) }];
  });
  await cache.setMany('feel', THREAD_WORDS, new Map(merged));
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
      ...(says ? { says } : {}),
    },
  ];
}

function plain(written: string, length: number): string {
  return storable(htmlToPlainText(written.replace(SPOILER, ' ')).slice(0, length)).trim();
}
