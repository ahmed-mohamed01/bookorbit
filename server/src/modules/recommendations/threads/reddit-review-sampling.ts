import type { RedditComment } from './reddit-data';

const RELEASE =
  /\b(?:release\s+date|out\s+now|is\s+out(?!\s+of\s+print\b)|available\s+now|pre[-\s]?order|cover\s+reveal|giveaway|ama|announced|narrator|sale)\b|\$\s*(?:\d|\.\d)/i;
const UPDATE = /\b(?:has\s+finished\s+writing|word\s+count|progress\s+update|trailer|chapters?\s+preview)\b/i;
const POSSIBLE_UPDATE = /\b(?:is\s+(?:finished|done)|coming)\b/i;
const SPOILERS = /\b(?:spoilers|final\s+discussion|read[-\s]along|ending\s+explained)\b/i;
const OPINION = /\b(?:review|thoughts|opinion)\b/i;
const FINISHED_READING = /^\s*finished\b|\b(?:(?:just|i|finally)\s+finished|finished\s+reading)\b/i;
const LONG_REVIEW_CHARACTERS = 40;
const CLAIMS_AUTHORSHIP =
  /\b(?:i(?:['’]m| am) the author|(?:(?:i|we) (?:wrote|(?:just )?published) (?:this|the)|(?:my|our)(?: (?:new|debut|latest|upcoming|first|next)){0,2}) (?:book|novel|audiobook)(?!\s+(?:club|review)\b))\b/i;
const MY_BOOK =
  /\bmy[^\S\r\n]+(?!(?:favou?rite|review)\b)(?:(?!my\b)[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*[^\S\r\n]+){0,5}(?:book|novel|story|series|release|debut)\b(?!\s+(?:club|review)\b)/iu;
const SELF_RELEASE = /\b(?:i|we) (?:just )?(?:released|published|launched) (?:my|our)\b/i;

export function isReviewAnnouncement(title: string): boolean {
  return (
    RELEASE.test(title) || UPDATE.test(title) || (!OPINION.test(title) && POSSIBLE_UPDATE.test(title.replace(/\bcoming[\s-]+of[\s-]+age\b/gi, '')))
  );
}

export function reviewThreadRank(title: string): number {
  if (isReviewAnnouncement(title) || SPOILERS.test(title.replace(/\b(?:no|without)\s+spoilers\b/gi, ''))) return 2;
  return OPINION.test(title) || FINISHED_READING.test(title) ? 0 : 1;
}

export function isFocusedReviewTitle(title: string, remainder: string): boolean {
  return /\b(?:review|thoughts)\b/i.test(title) || remainder.split(' ').filter(Boolean).length <= 2;
}

export function isLongReviewComment(body: string): boolean {
  return body.length >= LONG_REVIEW_CHARACTERS;
}

export function compareReviewComments(a: RedditComment, b: RedditComment): number {
  return Number(isLongReviewComment(b.body)) - Number(isLongReviewComment(a.body)) || b.score - a.score;
}

export function hasReviewWords(body: string): boolean {
  return (body.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0) >= 5;
}

export function reviewCommentAccountFilter(title: string, body: string, postAuthor: unknown): (data: Record<string, unknown>) => boolean {
  const text = `${title}\n${body}`;
  const release = RELEASE.test(text) || UPDATE.test(title) || POSSIBLE_UPDATE.test(title) || /\bis\s+live\b/i.test(text);
  const selfAnnouncement = (release && (CLAIMS_AUTHORSHIP.test(text) || MY_BOOK.test(text))) || SELF_RELEASE.test(text);
  const username = typeof postAuthor === 'string' && /^[a-z0-9_-]+$/i.test(postAuthor) ? postAuthor.toLowerCase() : undefined;
  return ({ author, is_submitter }) => {
    const commenter = typeof author === 'string' ? author.toLowerCase() : undefined;
    if (commenter === 'automoderator') return false;
    return !selfAnnouncement || (is_submitter !== true && (username === undefined || commenter !== username));
  };
}
