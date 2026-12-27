/** Lines of description the closed About box shows. */
export const DESCRIPTION_LINES = 4

/**
 * Whether a description is long enough to need Read more. Decided from the text, not by measuring the
 * rendered box, so the toggle is there on the first paint and the panel never shifts.
 */
export function isLongDescription(text: string | null | undefined): boolean {
  if (!text) return false
  return text.length > 280 || text.split('\n').length > DESCRIPTION_LINES
}

/** Below this the card keeps the original copy: a caps run that leaves a fragment is not worth cutting. */
const MIN_CARD_DESCRIPTION_LENGTH = 40

function isSingleCapitalLetter(word: string): boolean {
  const letters = word.replace(/[^\p{L}]/gu, '')
  return letters.length === 1 && !/\p{Ll}/u.test(letters)
}

/**
 * Publisher copy for the card, with the opening all-caps marketing run removed. A lone "A" or "I"
 * before a normal word is the start of a sentence, not marketing, so the run stops before it.
 */
export function cardDescription(text: string | null | undefined): string | null {
  if (!text) return null
  const normalized = text.trim().replace(/\s+/g, ' ')
  if (!normalized) return null

  const words = normalized.split(' ')
  let run = 0
  while (run < words.length) {
    const word = words[run] ?? ''
    if (/\p{Ll}/u.test(word)) break
    if (isSingleCapitalLetter(word) && /\p{Ll}/u.test(words[run + 1] ?? '')) break
    run++
  }
  if (run < 2) return normalized

  const rest = words.slice(run).join(' ')
  return rest.length >= MIN_CARD_DESCRIPTION_LENGTH ? rest : normalized
}
