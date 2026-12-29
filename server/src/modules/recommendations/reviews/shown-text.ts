import { storable } from '../feel/reader-reviews';

/** Control characters except line breaks and tabs, and marks that turn the direction of the text after them. */
const HIDDEN = /[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu;

/** Text from a site as an app may show it. Its markup and spoilers were removed when it was saved. */
export function shownText(text: string, limit: number): string {
  return storable(text.replace(HIDDEN, '').slice(0, limit)).trim();
}
