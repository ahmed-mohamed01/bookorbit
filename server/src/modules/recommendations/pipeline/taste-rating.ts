/** Fewer of the reader's own books with a site rating than this say too little to learn from. */
export const MIN_CALIBRATION_BOOKS = 15;
/** A pick's site rating counts fully once this many readers gave it. */
export const RATING_COUNT_PRIOR = 100;
/** The share of the reader's books at each end left out when setting the curve's range, so one outlier can't stretch it. */
const RANGE_TAIL = 0.1;

export interface CalibrationPoint {
  /** The book's site rating. */
  rating: number;
  /** The reader's verdict on it, -1 to 1. */
  verdict: number;
  weight: number;
}

interface Block {
  rating: number;
  verdict: number;
  weight: number;
}

/**
 * A non-decreasing curve from site rating to the reader's expected verdict (pool adjacent violators), read between
 * points by straight lines and flat beyond the ends.
 */
export function fitCurve(points: CalibrationPoint[]): (rating: number) => number {
  const sorted = [...points].filter(({ weight }) => weight > 0).sort((a, b) => a.rating - b.rating);
  const blocks: Block[] = [];
  for (const { rating, verdict, weight } of sorted) {
    blocks.push({ rating: rating * weight, verdict: verdict * weight, weight });
    while (blocks.length > 1 && blocks.at(-2)!.verdict / blocks.at(-2)!.weight > blocks.at(-1)!.verdict / blocks.at(-1)!.weight) {
      const last = blocks.pop()!;
      const previous = blocks.at(-1)!;
      previous.rating += last.rating;
      previous.verdict += last.verdict;
      previous.weight += last.weight;
    }
  }
  const knots = blocks.map(({ rating, verdict, weight }) => ({ x: rating / weight, y: verdict / weight }));
  return (rating) => {
    if (!knots.length) return 0;
    if (rating <= knots[0].x) return knots[0].y;
    if (rating >= knots.at(-1)!.x) return knots.at(-1)!.y;
    const after = knots.findIndex(({ x }) => x >= rating);
    const [a, b] = [knots[after - 1], knots[after]];
    return b.x === a.x ? b.y : a.y + ((b.y - a.y) * (rating - a.x)) / (b.x - a.x);
  };
}

/**
 * Turns a site rating into the reader's own scale, 0 to 1: where it falls between the low and high end of the books
 * the reader has an opinion of, by what the reader thought of books rated like it. Undefined while too few of the
 * reader's books have a site rating, so the build keeps the plain star part.
 */
export function tasteRatingScale(points: CalibrationPoint[]): ((rating: number) => number) | undefined {
  if (points.length < MIN_CALIBRATION_BOOKS) return undefined;
  const curve = fitCurve(points);
  const ratings = points.map(({ rating }) => rating).sort((a, b) => a - b);
  const at = (share: number) => ratings[Math.min(ratings.length - 1, Math.max(0, Math.round(share * (ratings.length - 1))))];
  const [low, high] = [curve(at(RANGE_TAIL)), curve(at(1 - RANGE_TAIL))];
  if (high - low < 1e-6) return undefined;
  return (rating) => Math.min(1, Math.max(0, (curve(rating) - low) / (high - low)));
}

/**
 * Each pick's rating part on the reader's scale, drawn toward the build's median by how few readers rated it.
 * Undefined for a pick with no site rating, so its Audible stars stand in rather than the median.
 */
export function tasteRatingParts(raw: ({ part: number; count: number } | undefined)[]): (number | undefined)[] | undefined {
  const known = raw.flatMap((value) => (value ? [value.part] : [])).sort((a, b) => a - b);
  if (!known.length) return undefined;
  const middle = Math.floor(known.length / 2);
  const typical = known.length % 2 ? known[middle] : (known[middle - 1] + known[middle]) / 2;
  return raw.map((value) => value && typical + ((value.part - typical) * value.count) / (value.count + RATING_COUNT_PRIOR));
}

/** At least this many rated near neighbours before a pick's lane moves its rating. */
export const MIN_LANE_NEIGHBOURS = 5;
const FULL_LANE_NEIGHBOURS = 10;

/**
 * A pick's rating read within its lane: readers of some kinds of book rate lower across the board (LitRPG against
 * epic fantasy, say), so the rating moves by how far the reader's books nearest it sit from the reader's books overall.
 */
export function laneRating(rating: number, neighbourRatings: number[], poolMedian: number): number {
  if (neighbourRatings.length < MIN_LANE_NEIGHBOURS) return rating;
  const sorted = [...neighbourRatings].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const laneMedian = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return rating - (laneMedian - poolMedian) * Math.min(1, sorted.length / FULL_LANE_NEIGHBOURS);
}
