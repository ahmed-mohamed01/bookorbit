// Thresholds, picked on a 64 px thumbnail where thin text lines blur into light grey:
// a pixel counts as paper when it is bright (Rec. 601 luma >= 150, so aged cream and grey scans count) and nearly
// colourless (channel spread <= 36, so a tinted cover does not). A page is mostly paper, with ink on the rest, so
// 90% leaves room for dense text and still keeps covers with a white background and a large picture or title.
const PAPER_MIN_LUMA = 150;
const PAPER_MAX_SPREAD = 36;
const PAPER_MIN_SHARE = 0.9;

/** Whether raw 8-bit pixels (`channels` per pixel, grey or RGB) look like a scanned text page rather than a cover. */
export function looksLikeTextPage(pixels: Uint8Array, channels: number): boolean {
  if (channels !== 1 && channels !== 3 && channels !== 4) return false;
  const count = Math.floor(pixels.length / channels);
  if (!count) return false;
  let paper = 0;
  for (let i = 0; i < count; i++) {
    const at = i * channels;
    const r = pixels[at];
    const g = channels === 1 ? r : pixels[at + 1];
    const b = channels === 1 ? r : pixels[at + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma >= PAPER_MIN_LUMA && Math.max(r, g, b) - Math.min(r, g, b) <= PAPER_MAX_SPREAD) paper++;
  }
  return paper / count >= PAPER_MIN_SHARE;
}
