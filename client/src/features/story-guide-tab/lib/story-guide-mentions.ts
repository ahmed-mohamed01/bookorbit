export interface MentionPart {
  text: string
  /** The entry the text names, when it is a link. */
  key?: string
}

/** `linked` holds entries an earlier part of the same paragraph already links. */
export type MentionMatcher = (text: string, self?: string, linked?: Iterable<string>) => MentionPart[]

interface Named {
  key: string
  name: string
  aliases: { name: string }[]
}

/** How a name that opens another entry looks wherever the guide shows one. */
export const ENTRY_LINK_CLASS =
  'underline decoration-muted-foreground/60 decoration-dotted underline-offset-[3px] hover:decoration-current hover:decoration-solid'

const MIN_NAME = 2

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** How a sentence can write the name: exactly, or with a leading "The" lowered mid-sentence. */
function spellings(name: string): string[] {
  return /^The\s/.test(name) ? [name, `t${name.slice(1)}`] : [name]
}

/**
 * Splits text into plain runs and links to the entries it names, longest name first, each entry linked once.
 * Names match case-sensitively, so an entry named like a common word ("Gate") never links ordinary prose.
 * A name two entries share stays plain rather than guess. A name that stays plain still covers its span,
 * so a shorter name inside it never links on its own.
 */
export function mentionMatcher(entries: Named[]): MentionMatcher {
  const keyOf = new Map<string, string | null>()
  for (const entry of entries) {
    for (const name of [entry.name, ...entry.aliases.map(({ name }) => name)]) {
      const trimmed = name.trim()
      if (trimmed.length < MIN_NAME) continue
      for (const spelling of spellings(trimmed)) {
        const known = keyOf.get(spelling)
        keyOf.set(spelling, known === undefined || known === entry.key ? entry.key : null)
      }
    }
  }
  if (!keyOf.size) return (text) => [{ text }]
  const names = [...keyOf.keys()].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(escaped).join('|')})(?![\\p{L}\\p{N}])`, 'gu')

  return (text, self, already = []) => {
    const parts: MentionPart[] = []
    const linked = new Set(already)
    let at = 0
    for (const match of text.matchAll(pattern)) {
      const key = keyOf.get(match[0])
      if (!key || key === self || linked.has(key)) continue
      linked.add(key)
      if (match.index > at) parts.push({ text: text.slice(at, match.index) })
      parts.push({ text: match[0], key })
      at = match.index + match[0].length
    }
    if (at < text.length) parts.push({ text: text.slice(at) })
    return parts.length ? parts : [{ text }]
  }
}
