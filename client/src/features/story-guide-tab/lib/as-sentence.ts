const ENDS_SENTENCE = /[.!?…:;]["'”’)\]]*$/u
const NEEDS_STOP = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\d]["'”’)\]]*$/u
const LOWER_FIRST = /^(["'“‘(\[]*)(\p{Ll})/u

/** Model lines arrive as fragments; shown as prose they start with a capital and end with a stop. */
export function asSentence(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return trimmed
  const capitalised = trimmed.replace(LOWER_FIRST, (_, open: string, first: string) => open + first.toLocaleUpperCase())
  return ENDS_SENTENCE.test(capitalised) || !NEEDS_STOP.test(capitalised) ? capitalised : `${capitalised}.`
}
