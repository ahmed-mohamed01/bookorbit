import { withoutRepeatedQuotes } from '../critics/critic-site';
import type { AudibleReview, OpinionSources } from '../opinions/opinion-sources';
import { sampleReviews } from '../opinions/opinions-summary.service';
import { NO_MORE_TEXT, readerSource, RECORD_SOURCES, withMoreReviews, type MoreText, type RecordSource } from './reader-reviews';

export const RECORD_REVIEW_CHARACTERS = 24_000;

export interface RecordText {
  publisher: string | null;
  critics: string[];
  helpful: string[];
  critical: string[];
  threads: string[];
  /** The sources whose text is in here. */
  from: RecordSource[];
  /** The Audible product whose listener reviews are in here, when it is known. */
  audibleId?: string;
}

export function recordText(
  description: string | null,
  sources: OpinionSources | undefined,
  more: MoreText = NO_MORE_TEXT,
  budget = RECORD_REVIEW_CHARACTERS,
): RecordText {
  const all = withMoreReviews(sources, more);
  const mixed = { ...all, critics: withoutRepeatedQuotes(all.critics) };
  const { critics, helpful, critical } = sampleReviews(mixed, budget);
  const from = new Set<RecordSource>([
    ...critics.map(({ index }) => mixed.critics[index].review.source),
    ...sampledSources(helpful, mixed.audible?.helpful ?? []),
    ...sampledSources(critical, mixed.audible?.critical ?? []),
  ]);
  // Its quotes were read from the critics themselves. Not naming it would make the record due again every day.
  all.critics.forEach(({ review, excerpt }, index) => {
    if (excerpt && !mixed.critics[index].excerpt) from.add(review.source);
  });
  if (more.threads.length) from.add('reddit');
  const audibleId = from.has('audible') ? mixed.audible?.audibleId : undefined;
  return {
    publisher: description,
    critics: critics.map(({ text }) => text),
    helpful,
    critical,
    threads: more.threads,
    from: RECORD_SOURCES.filter((source) => from.has(source)),
    ...(audibleId && { audibleId }),
  };
}

export function reviewsRead(text: RecordText): number {
  return text.critics.length + text.helpful.length + text.critical.length;
}

/** The sample holds the start of each review in list order, and may have left some out, so each text is matched to the next one it starts. */
function sampledSources(sample: string[], reviews: AudibleReview[]): RecordSource[] {
  let next = 0;
  return sample.flatMap((text) => {
    const index = reviews.findIndex(({ title, body }, at) => {
      const start = `${title}\n${body}`;
      return at >= next && (start.startsWith(text) || text.startsWith(start));
    });
    if (index < 0) return [];
    next = index + 1;
    return [readerSource(reviews[index])];
  });
}
