/** A book a reader named in a "books like X" thread, as the AI read it. */
export interface ThreadMention {
  threadId: string;
  title: string;
  author: string | null;
  sentiment: 'recommend' | 'warn';
  preview?: boolean;
  /** The highest score of a comment naming it; the thread's own score when the asker named it. */
  score: number;
}

export interface ThreadBook {
  title: string;
  author: string;
  /** Threads that recommend it. */
  threads: number;
  evidence?: number;
  topScore: number;
}

/** Where each anchor's thread books are saved in the feel cache, by work key. */
export const SAVED_THREADS = 'threads';
export const SAVED_THREADS_VERSION = 1;

/** The stored list with the looked-up books of an anchor's threads. */
export function likeListId(key: string): string {
  return `reddit:like:${key}`;
}

/** One upvoted comment counts as much as a second thread. */
export const STRONG_COMMENT_SCORE = 10;
export const MIN_THREADS = 2;

interface ThreadSpelling {
  title: string;
  author: string;
  authorName: string;
  threads: Set<string>;
}

interface ThreadGroup {
  spellings: Map<string, ThreadSpelling>;
  recommend: Map<string, number>;
  warn: Map<string, number>;
  topScore: number;
}

function titleKey(title: string): string {
  return title
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/^(the|a|an)\s+/, '')
    .replace(/(?<=[\p{L}\p{M}])s[^\p{L}\p{M}\p{N}]*$/u, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
}

function authorName(author: string): string {
  return author
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function sameAuthor(left: string, right: string): boolean {
  return ` ${left} `.includes(` ${right} `) || ` ${right} `.includes(` ${left} `);
}

function addEvidence(book: ThreadGroup, mention: ThreadMention): void {
  const threads = mention.sentiment === 'warn' ? book.warn : book.recommend;
  threads.set(mention.threadId, Math.max(threads.get(mention.threadId) ?? 0, mention.preview ? 0.5 : 1));
  if (mention.sentiment === 'recommend' && !mention.preview) book.topScore = Math.max(book.topScore, mention.score);
}

/**
 * Books readers agree on: recommended in at least two threads, or in one comment readers upvoted. A book warned against
 * in as many threads as recommend it is left out. Books without an author can't be looked up and are left out too.
 */
export function threadConsensus(mentions: ThreadMention[]): ThreadBook[] {
  const byTitle = new Map<string, ThreadGroup[]>();
  const books: ThreadGroup[] = [];
  const unattributed: { id: string; mention: ThreadMention }[] = [];
  for (const mention of mentions) {
    const id = titleKey(mention.title);
    if (!id) continue;
    const author = mention.author?.trim();
    const name = authorName(author ?? '');
    if (!author || !name) {
      unattributed.push({ id, mention });
      continue;
    }
    const groups = byTitle.get(id) ?? [];
    let book = groups.find((group) => [...group.spellings.values()].every((spelling) => sameAuthor(spelling.authorName, name)));
    if (!book) {
      book = { spellings: new Map(), recommend: new Map(), warn: new Map(), topScore: 0 };
      groups.push(book);
      byTitle.set(id, groups);
      books.push(book);
    }
    const spellingKey = JSON.stringify([mention.title.toLowerCase(), author.toLowerCase()]);
    const spelling = book.spellings.get(spellingKey) ?? { title: mention.title, author, authorName: name, threads: new Set<string>() };
    spelling.threads.add(mention.threadId);
    book.spellings.set(spellingKey, spelling);
    addEvidence(book, mention);
  }
  for (const { id, mention } of unattributed) {
    const groups = byTitle.get(id);
    if (groups?.length === 1) addEvidence(groups[0], mention);
  }
  return books.flatMap((book): ThreadBook[] => {
    const threads = book.recommend.size;
    const evidence = [...book.recommend.values()].reduce((sum, weight) => sum + weight, 0);
    const warnings = [...book.warn.values()].reduce((sum, weight) => sum + weight, 0);
    if (evidence <= warnings) return [];
    if (evidence < MIN_THREADS && book.topScore < STRONG_COMMENT_SCORE) return [];
    const { title, author } = [...book.spellings.values()].sort((a, b) => b.threads.size - a.threads.size || b.author.length - a.author.length)[0];
    return [{ title, author, threads, topScore: book.topScore, ...(evidence === threads ? {} : { evidence }) }];
  });
}
