import type { DiscoverReddit, DiscoverRedditComment, DiscoverRedditThread } from '@bookorbit/types';

import { REDDIT_ID, SUBREDDIT_NAME } from '../threads/reddit-data';
import type { CommentThread, ThreadWords } from '../threads/thread-words';
import { shownText } from './shown-text';

const MAX_COMMENT_CHARACTERS = 1_000;
const MAX_TITLE_CHARACTERS = 300;

/** A book's saved comments by thread. One without a usable thread stands alone. */
export function redditThreads(words: ThreadWords[]): Pick<DiscoverReddit, 'threads' | 'otherComments'> {
  const groups = new Map<string, { thread: CommentThread; words: ThreadWords[] }>();
  const otherComments: DiscoverRedditComment[] = [];
  for (const word of [...words].sort((a, b) => b.score - a.score)) {
    const { thread } = word;
    if (!thread || !REDDIT_ID.test(thread.id) || !SUBREDDIT_NAME.test(thread.subreddit) || !shownText(thread.title, MAX_TITLE_CHARACTERS)) {
      otherComments.push(comment(word));
      continue;
    }
    const group = groups.get(thread.id);
    if (group) group.words.push(word);
    else groups.set(thread.id, { thread, words: [word] });
  }
  const threads = [...groups.values()]
    .map(({ thread: { id, title, subreddit, score }, words: said }): DiscoverRedditThread => ({
      id,
      title: shownText(title, MAX_TITLE_CHARACTERS),
      subreddit,
      url: `https://www.reddit.com/r/${subreddit}/comments/${id}/`,
      score,
      lean: threadLean(said),
      comments: said.map(comment),
    }))
    .sort((a, b) => b.score - a.score);
  return { threads, otherComments };
}

function threadLean(words: ThreadWords[]): DiscoverRedditThread['lean'] {
  if (words.some(({ says }) => says === 'recommend' || says === undefined)) return 'recommend';
  return words.every(({ says }) => says === 'warn') ? 'warn' : 'neutral';
}

function comment({ id, text, score }: ThreadWords): DiscoverRedditComment {
  return { id, text: shownText(text, MAX_COMMENT_CHARACTERS), score };
}
