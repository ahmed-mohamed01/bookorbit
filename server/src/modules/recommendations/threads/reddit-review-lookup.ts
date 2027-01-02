import type { RedditThread } from './reddit-data';
import type { reviewBook, ReviewBook } from './reddit-review-book';
import type { ReviewThread } from './reddit-review-extraction';
import { hasReviewWords, isFocusedReviewTitle, isReviewAnnouncement, reviewThreadRank } from './reddit-review-sampling';

export const MAX_OPEN_THREADS = 5;
export const BACKGROUND_THREADS = 2;
export const DAY_MS = 86_400_000;
export const HOUR_MS = DAY_MS / 24;
const FIRST_OPENED_WAIT = 10 * 60_000;

export interface SavedAnswer {
  version: 1;
  at: number;
  comments: number;
  threads: string[];
  tries: number;
  retryAt: number;
  source?: ReviewBook;
  commentIds?: string[];
  attempts?: number;
  next?: string[];
  full?: true;
  capped?: true;
  /** A failed or stopped read left good threads behind, so the background comes back before the refresh. */
  interrupted?: true;
  /** Weak threads whose read failed. `next` holds only good ones. */
  retryTargets?: ReviewTarget[];
  topUp?: { tries: number; retryAt: number; at?: number; capped?: true };
}

export type ReviewTarget = { id: string; fallback: boolean; rank?: number; retry?: true };

export interface ReviewProgress {
  version: 1;
  at: number;
  source: ReviewBook;
  threads: ReviewThread[];
  state: 'reading' | 'ready';
  outages?: number;
  opened?: boolean;
  topUpAt?: number;
  attempts?: number;
  next?: string[];
  retryTargets?: ReviewTarget[];
  interrupted?: true;
  keptGood?: true;
  pending?: { targets?: ReviewTarget[]; remaining: number; spent?: number; afterAnnouncement: boolean };
}

export function readCap(opened: boolean): number {
  return 1 + (opened ? MAX_OPEN_THREADS : BACKGROUND_THREADS);
}

export function notDue(answer: SavedAnswer | undefined, now = Date.now()): boolean {
  return !!answer && answerDueAt(answer) > now;
}

function answerDueAt(answer: SavedAnswer): number {
  if (answer.version !== 1 || !Number.isFinite(answer.retryAt)) return 0;
  const due = retryDueAt(answer);
  const unfinished = answer.tries === 0 && !answer.capped && !answer.threads?.length && hasTargetsLeft(answer);
  return unfinished ? Math.min(due, answer.at + HOUR_MS) : due;
}

export function reviewFinished(answer: SavedAnswer): boolean {
  return answer.full === true && ((answer.threads?.length ?? 0) >= MAX_OPEN_THREADS || !answer.next?.length);
}

function hasTargetsLeft({ next, retryTargets }: Pick<SavedAnswer, 'next' | 'retryTargets'>): boolean {
  return !!next?.length || !!retryTargets?.length;
}

export function answerDue(answer: SavedAnswer | undefined, opened: boolean, now = Date.now()) {
  if (!answer) return 'refresh';
  const finished = reviewFinished(answer);
  if (!notDue(answer, now)) {
    return answer.tries > 0 || (!finished && (!answer.next || hasTargetsLeft(answer)) && !answer.threads?.length) ? 'retry' : 'refresh';
  }
  if (topUpDueAt(answer, opened) <= now) return 'topUp';
}

function topUpDueAt(answer: SavedAnswer, opened: boolean): number {
  if (answer.tries > 0 || reviewFinished(answer) || answer.capped) return Infinity;
  const topUp = answer.topUp;
  if (!topUp || (topUp.tries === 0 && !topUp.capped)) {
    if (opened) return 0;
    return answer.interrupted || answer.full ? (topUp?.at ?? answer.at) + HOUR_MS : Infinity;
  }
  return retryDueAt({ ...topUp, at: topUp.at ?? answer.at });
}

/** When the background owes an unfinished answer a turn. A normal answer with one or two threads owes none. */
export function unfinishedDueAt(answer: SavedAnswer): number | undefined {
  if (reviewFinished(answer)) return;
  if (answer.tries > 0 || answer.interrupted || answer.full || !answer.threads?.length) {
    return Math.min(answerDueAt(answer), topUpDueAt(answer, false));
  }
}

/** Older rows can hold a date days away. */
function retryDueAt({ at, tries, retryAt, capped }: Pick<SavedAnswer, 'at' | 'tries' | 'retryAt' | 'capped'>): number {
  return tries > 0 && !capped && Number.isFinite(at) ? Math.min(retryAt, at + HOUR_MS) : retryAt;
}

function failedAttempt(previous: number | undefined, at: number, soon: boolean) {
  const tries = previous !== undefined && Number.isSafeInteger(previous) && previous >= 0 ? previous + 1 : 1;
  return { tries, retryAt: at + (soon && tries === 1 ? FIRST_OPENED_WAIT : HOUR_MS) };
}

/** Older failed rows kept no record of a weak thread, so an empty list there calls for a new search. */
export function savedReviewTargets({ next, retryTargets, tries, topUp }: SavedAnswer): ReviewTarget[] | undefined {
  if (!next || (!next.length && !retryTargets && (topUp?.tries ?? tries) > 0)) return;
  return [...next.map((id): ReviewTarget => ({ id, fallback: false, rank: 1 })), ...(retryTargets ?? [])];
}

export function keepForRetry(target: ReviewTarget): ReviewTarget {
  return goodTarget(target) ? target : { ...target, retry: true };
}

export function canReadTarget(target: ReviewTarget, attempts: number, afterAnnouncement: boolean, hasSavedThreads: boolean): boolean {
  if (attempts >= BACKGROUND_THREADS) return goodTarget(target);
  return !target.fallback || (!hasSavedThreads && (attempts === 0 || afterAnnouncement));
}

export function goodTarget({ fallback, rank }: ReviewTarget): boolean {
  return !fallback && rank !== 2;
}

export function unreadReviewTargets(targets: ReviewTarget[]): string[] {
  return targets.filter(goodTarget).map(({ id }) => id);
}

export function appendRetryTargets(unread: ReviewTarget[], retries: ReviewTarget[]): ReviewTarget[] {
  return [...new Map([...retries, ...unread].map((target) => [target.id, target])).values()];
}

export function reviewThreadBatch(progress: ReviewProgress, targets: ReviewTarget[] | null, saved: SavedAnswer | undefined) {
  const savedIds = new Set(saved?.threads);
  const threads = [...progress.threads];
  const keptIds = new Set([...savedIds, ...threads.map(({ post }) => post.id)]);
  const candidates = targets?.filter(({ id }) => !keptIds.has(id)) ?? [];
  return {
    progress,
    threads,
    keptIds,
    candidates,
    unread: candidates,
    hasTargets: targets !== null,
    hasSavedThreads: savedIds.size > 0,
    attempts: progress.attempts ?? (saved?.attempts ?? savedIds.size) + threads.length,
    afterAnnouncement: progress.pending?.afterAnnouncement ?? false,
  };
}

export function matchReadThread(
  full: ReviewThread,
  match: ReturnType<typeof reviewBook>,
  { fallback }: ReviewTarget,
  later: boolean,
): { announcement?: boolean; thread?: ReviewThread } {
  if (!match.scanTitle(full.post.title).readable) return {};
  const title = match.withoutNames(full.post.title);
  if (later && reviewThreadRank(title) === 2) return {};
  const announcement = isReviewAnnouncement(title);
  if (
    fallback &&
    ![full.post.title, full.post.body, ...full.comments.map(({ body }) => body)].some((text) => {
      const { author, series } = match.evidence(text);
      return author === 3 || series;
    })
  )
    return { announcement };

  const comments = full.comments.filter(({ body }) => hasReviewWords(body));
  return { announcement, ...(comments.length && { thread: { post: full.post, comments } }) };
}

export function remainingTargets(
  progress: ReviewProgress | undefined,
  saved: ReviewTarget[] | undefined,
  held: string[],
  kept: string[],
): Pick<SavedAnswer, 'next' | 'retryTargets'> {
  const keptIds = new Set(kept);
  const targets = progress?.pending?.targets ?? (progress?.next ? undefined : saved);
  const unread = targets ? unreadReviewTargets(targets) : progress?.next;
  const retries = progress?.retryTargets ?? [];
  const next = [...new Set([...held, ...(unread ?? []), ...unreadReviewTargets(retries)])].filter((id) => !keptIds.has(id));
  const weak = progress?.keptGood ? [] : [...(targets ?? []), ...retries].filter(({ id, retry }) => retry && !keptIds.has(id) && !held.includes(id));
  if (!unread && !next.length && !weak.length) return {};
  return { next, retryTargets: appendRetryTargets([], weak) };
}

type AnswerDetails = Pick<SavedAnswer, 'at' | 'threads' | 'commentIds' | 'attempts' | 'next' | 'source' | 'interrupted' | 'retryTargets'>;

export function finishReviewAnswer(
  previous: SavedAnswer | undefined,
  addition: AnswerDetails,
  { soon, failed, topUp, cappedUntil, missed }: { soon: boolean; failed: boolean; topUp: boolean; cappedUntil?: number; missed?: boolean },
): SavedAnswer {
  if (topUp && previous) {
    if (failed) {
      const topUp = { ...failedAttempt(previous.topUp?.tries, addition.at, soon), at: addition.at };
      // A refresh before the next try would skip the wait.
      const retryAt = Math.max(previous.retryAt, topUp.retryAt);
      return { ...previous, next: addition.next, retryTargets: addition.retryTargets, interrupted: true, retryAt, topUp };
    }
    const answer = mergeTopUp(previous, addition);
    if (!addition.threads.length) answer.at = previous.at;
    if (cappedUntil !== undefined && !answer.full && (!addition.threads.length || cappedUntil > addition.at)) {
      answer.topUp = { tries: addition.threads.length ? 0 : (previous.topUp?.tries ?? 0), retryAt: cappedUntil, capped: true };
    } else if (!answer.full && !addition.threads.length) {
      answer.topUp = { tries: 0, retryAt: addition.at, at: addition.at };
    }
    return missed ? retryMissed(answer, addition.at, previous.topUp?.tries, cappedUntil) : answer;
  }
  const full = !failed && lookedThrough(addition.threads, addition);
  const timing = failed
    ? failedAttempt(previous?.version === 1 ? previous.tries : undefined, addition.at, soon)
    : cappedUntil !== undefined && !full && !addition.threads.length
      ? { tries: previous?.tries ?? 0, retryAt: cappedUntil, capped: true as const }
      : { tries: 0, retryAt: addition.at + (full || addition.threads.length ? 30 * DAY_MS : HOUR_MS) };
  const answer: SavedAnswer = {
    version: 1,
    ...addition,
    ...timing,
    comments: addition.commentIds?.length ?? 0,
    ...(full && { full: true, interrupted: undefined }),
    ...(!full &&
      addition.threads.length > 0 &&
      cappedUntil !== undefined &&
      cappedUntil > addition.at && {
        topUp: { tries: 0, retryAt: cappedUntil, capped: true },
      }),
  };
  return missed && addition.threads.length ? retryMissed(answer, addition.at, undefined, cappedUntil) : answer;
}

/** An open that kept a thread but missed another is retried like an open that kept none. */
function retryMissed(answer: SavedAnswer, at: number, tries: number | undefined, cappedUntil = 0): SavedAnswer {
  if (answer.full) return answer;
  const attempt = failedAttempt(tries, at, true);
  return { ...answer, topUp: cappedUntil > at ? { tries: attempt.tries, retryAt: cappedUntil, capped: true } : { ...attempt, at } };
}

function lookedThrough(threads: string[], left: Pick<SavedAnswer, 'next' | 'retryTargets'>): boolean {
  return threads.length >= MAX_OPEN_THREADS || (left.next?.length === 0 && !hasTargetsLeft(left));
}

export function mergeTopUp(saved: SavedAnswer, addition: AnswerDetails): SavedAnswer {
  const commentIds = [...new Set([...(saved.commentIds ?? []), ...(addition.commentIds ?? [])])];
  const answer: SavedAnswer = {
    ...saved,
    ...addition,
    source: saved.source ?? addition.source,
    threads: [...new Set([...saved.threads, ...addition.threads])],
    commentIds,
    comments: saved.comments + commentIds.length - new Set(saved.commentIds).size,
  };
  delete answer.topUp;
  if (lookedThrough(answer.threads, answer)) {
    answer.full = true;
    delete answer.interrupted;
  } else delete answer.full;
  // Held threads can be labelled after the refresh date; refreshing at once would buy them again.
  if ((!saved.threads.length || saved.retryAt <= addition.at) && (answer.threads.length || answer.full)) answer.retryAt = addition.at + 30 * DAY_MS;
  return answer;
}

export function rankedReviewTargets(candidates: RedditThread[], match: ReturnType<typeof reviewBook>): ReviewTarget[] {
  const readable = candidates.flatMap((post) => {
    if ((post.commentCount ?? 0) < 3) return [];
    const title = match.scanTitle(post.title);
    if (!title.readable) return [];
    const { author, series } = match.evidence(`${post.title}\n${post.body}`);
    const fallback = author !== 3 && !series && !title.strong;
    const remainder = match.withoutNames(post.title);
    return [
      {
        post,
        author,
        strong: title.strong,
        fallback,
        rank: reviewThreadRank(remainder),
        focused: isFocusedReviewTitle(remainder, match.withoutCredits(remainder)),
      },
    ];
  });
  readable.sort(
    (a, b) =>
      Number(a.fallback) - Number(b.fallback) ||
      a.rank - b.rank ||
      Number(b.focused) - Number(a.focused) ||
      (a.fallback ? 0 : b.author - a.author || Number(b.strong) - Number(a.strong)) ||
      (b.post.commentCount ?? 0) - (a.post.commentCount ?? 0) ||
      b.post.score - a.post.score,
  );
  const seen = new Set<string>();
  return readable.flatMap(({ post, fallback, rank }) => {
    if (seen.has(post.id)) return [];
    seen.add(post.id);
    return [{ id: post.id, fallback, rank }];
  });
}
