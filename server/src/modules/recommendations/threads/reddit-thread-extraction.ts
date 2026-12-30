import type { JsonSchema } from '../../ai/ai-client.types';
import { authorToken, workKey } from '../pipeline/work-identity';
import { asRecord } from '../providers/discover-source';
import type { RedditComment } from './reddit-data';
import type { ThreadMention } from './thread-books';
import type { CommentThread, NamedComment } from './thread-words';

export const MAX_THREAD_CHARACTERS = 12_000;
export const MAX_POST_CHARACTERS = 1_500;
const MAX_COMMENT_CHARACTERS = 500;

export const BOOK_FIELDS = {
  title: { type: 'string', minLength: 1, maxLength: 200 },
  author: { type: 'string', maxLength: 120 },
} as const;

export const THREAD_BOOKS_SCHEMA = {
  type: 'object',
  properties: {
    books: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        properties: {
          ...BOOK_FIELDS,
          sentiment: { type: 'string', enum: ['recommend', 'warn'] },
          comments: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 20 } },
        },
        required: ['title', 'author', 'sentiment', 'comments'],
        additionalProperties: false,
      },
    },
  },
  required: ['books'],
  additionalProperties: false,
} satisfies JsonSchema;

export interface ShownComment {
  thread: CommentThread;
  original: RedditComment;
  excerpt: { id: string; text: string };
}

export function showComments(thread: CommentThread, comments: RedditComment[], budget: number): ShownComment[] {
  const { id, title, subreddit, score } = thread;
  const source = { id, title, subreddit, score };
  return comments.flatMap((original) => {
    const text = original.body.slice(0, MAX_COMMENT_CHARACTERS);
    if (text.length > budget) return [];
    budget -= text.length;
    return [{ thread: source, original, excerpt: { id: original.id, text } }];
  });
}

export function bookRows(json: unknown): Record<string, unknown>[] | null {
  const rows = asRecord(json)?.books;
  return Array.isArray(rows) ? rows.slice(0, 40).flatMap<Record<string, unknown>>((row) => asRecord(row) ?? []) : null;
}

export function readThreadRows(
  rows: Record<string, unknown>[],
  shown: ShownComment[],
  preview: boolean,
): { mentionsFound: ThreadMention[]; named: Map<string, NamedComment[]> } {
  const sources = new Map(shown.map((source) => [source.original.id, source]));
  const wordsByBook = new Map<string, Map<string, ThreadMention['sentiment']>>();
  const mentionsFound = rows.flatMap((row): ThreadMention[] => {
    const { title, author: writtenAuthor, sentiment, comments: ids } = row;
    if (typeof title !== 'string' || !title.trim() || (sentiment !== 'recommend' && sentiment !== 'warn')) return [];
    const named = Array.isArray(ids) ? ids.flatMap((id: unknown) => (typeof id === 'string' ? (sources.get(id) ?? []) : [])) : [];
    if (!named.length) return [];
    const author =
      typeof writtenAuthor === 'string' && writtenAuthor.trim() && !/^unknown( author)?$/i.test(writtenAuthor.trim()) ? writtenAuthor.trim() : null;
    if (author && authorToken(author) && !preview) {
      const key = workKey({ title, authors: [author] });
      const says = wordsByBook.get(key) ?? new Map<string, ThreadMention['sentiment']>();
      // A comment listed under both praises the book with a warning, so it counts as a recommendation.
      for (const {
        original: { id },
      } of named)
        says.set(id, says.get(id) === 'recommend' ? 'recommend' : sentiment);
      wordsByBook.set(key, says);
    }
    return [
      {
        threadId: named[0].thread.id,
        title: title.trim(),
        author,
        sentiment,
        ...(preview ? { preview } : {}),
        score: Math.max(...named.map(({ original }) => original.score)),
      },
    ];
  });
  const named = new Map(
    [...wordsByBook].map(([key, says]) => [
      key,
      shown.flatMap(({ original, thread }): NamedComment[] => {
        const said = says.get(original.id);
        return said ? [{ ...original, thread, says: said }] : [];
      }),
    ]),
  );
  return { mentionsFound, named };
}

export function mentions(text: string, title: string): boolean {
  const normal = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const target = normal(title).trim();
  return !!target && normal(text).includes(target);
}

export function promptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
}
