import { unmatchedItem } from '../awards/award-matcher.service';
import { listTitle } from '../lists/list-ranking';
import type { ListBook } from '../lists/list-book';
import type { Candidate, SeedList } from './pick-scoring';
import { seedVoices } from './seed-voices';
import { authorToken, sameWork, type WorkRef } from './work-identity';

export function addGoodreadsVotes(
  candidates: Candidate[],
  curated: Candidate[],
  aliases: [WorkRef, Candidate][],
  liked: SeedList[],
  disliked: SeedList[],
  answers: ReadonlyMap<string, ListBook[]>,
  allowed: (title: Candidate['title']) => boolean,
): void {
  const byAuthor = new Map<string, { work: WorkRef; candidate: Candidate }[]>();
  const index = (work: WorkRef, candidate: Candidate) => {
    for (const token of new Set(work.authors.map(authorToken).filter(Boolean))) {
      const entries = byAuthor.get(token) ?? [];
      entries.push({ work, candidate });
      byAuthor.set(token, entries);
    }
  };
  const find = (book: ListBook) =>
    book.authors
      .map((author) => byAuthor.get(authorToken(author))?.find(({ work }) => sameWork(work, book))?.candidate)
      .find((candidate) => candidate !== undefined);
  for (const candidate of candidates) index(candidate.title, candidate);
  for (const [work, candidate] of aliases) index(work, candidate);
  for (const candidate of curated) index(candidate.title, candidate);

  const voices = seedVoices(liked);
  for (const { seed } of [...liked, ...disliked]) {
    if (!seed.goodreadsId) continue;
    for (const [position, book] of (answers.get(seed.goodreadsId) ?? []).entries()) {
      let candidate = find(book);
      if (!candidate && seed.weight > 0) {
        const title = listTitle(unmatchedItem(book, { kind: 'seeds', seedTitle: seed.title, otherSeedCount: 0 }));
        if (!allowed(title)) continue;
        candidate = { title, votes: [], against: [], needsMatch: true };
        curated.push(candidate);
        index(title, candidate);
      }
      const vote = { seed, position, source: 'goodreads' as const };
      if (seed.weight < 0) candidate?.against.push(vote);
      else candidate?.votes.push({ ...vote, voice: voices.get(seed.rank) });
    }
  }
}
