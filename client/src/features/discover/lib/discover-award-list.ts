import type { DiscoverAwardMention } from '@bookorbit/types'

/** Wins lead, then the newest year. Ties keep the server's order. */
export function sortAwardMentions(awards: readonly DiscoverAwardMention[]): DiscoverAwardMention[] {
  return awards
    .map((award, index) => ({ award, index }))
    .sort((a, b) => rank(a.award) - rank(b.award) || b.award.year - a.award.year || a.index - b.index)
    .map(({ award }) => award)
}

function rank({ result }: DiscoverAwardMention): number {
  return result === 'winner' ? 0 : 1
}

export function awardTally(awards: readonly DiscoverAwardMention[]): { wins: number; nominations: number } {
  const wins = awards.filter(({ result }) => result === 'winner').length
  return { wins, nominations: awards.length - wins }
}
