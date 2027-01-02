import { HardcoverRequestError } from '../../metadata-fetch/providers/hardcover/hardcover.errors';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';

/** After Hardcover refused the key or a permission, or Audible a request for a candidate's reviews. */
export const REFUSED_REST_MS = 60 * 60_000;
/** After Hardcover could not be reached. */
export const HARDCOVER_DOWN_REST_MS = 5 * 60_000;
/** The metadata fetch's own waits after a throttle that names none. Its tracker does not export them, so a test compares the two. */
export const HARDCOVER_THROTTLE_REST_SECONDS: readonly number[] = [120, 300, 600, 1800, 3600];
/** A longer Retry-After is asked about again once a day, as for the critics' sites. */
const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60;

/**
 * Hasura names the fault in `extensions.code`, and answers a query for a table or field the key may not read as one
 * "not found in type".
 */
const PERMISSION_ERROR = /permission|access[- ]denied|forbidden|unauthori[sz]ed|unauthenticated|invalid-jwt|invalid-headers|not found in type/i;
const RATE_LIMIT_ERROR = /rate[- _]?limit|too many requests|throttl/i;

/**
 * Why no Hardcover request is worth making now. Refused: the key or a permission. Throttled: too many requests, or a 503.
 * Down: Hardcover could not be reached. Resting: it was not asked, because an earlier request began a rest.
 */
export type HardcoverFailure = { kind: 'refused' | 'down' | 'resting' } | { kind: 'throttled'; retryAfterSeconds?: number };

export class HardcoverRestingError extends Error {
  override readonly name = 'HardcoverRestingError';

  constructor() {
    super('Hardcover rests after an earlier refusal');
  }
}

/** How a failed Hardcover request is read: null when it says something about its own book only. */
export function hardcoverFailure(error: unknown): HardcoverFailure | null {
  if (error instanceof HardcoverRestingError) return { kind: 'resting' };
  if (error instanceof ProviderThrottleError) {
    const seconds = error.retryAfterSeconds;
    return seconds && seconds > 0 ? { kind: 'throttled', retryAfterSeconds: Math.min(seconds, MAX_RETRY_AFTER_SECONDS) } : { kind: 'throttled' };
  }
  if (!(error instanceof HardcoverRequestError)) return null;
  const { status } = error;
  if (status === 401 || status === 403) return { kind: 'refused' };
  if (status === 429 || status === 503) return { kind: 'throttled' };
  if (status === null || status >= 500) return { kind: 'down' };
  return graphqlFailure(error.cause);
}

/** The errors of a 200 answer. */
function graphqlFailure(errors: unknown): HardcoverFailure | null {
  if (!Array.isArray(errors)) return null;
  const texts = errors.map((error: { message?: unknown; extensions?: { code?: unknown } } | null) =>
    [error?.extensions?.code, error?.message].filter((part) => typeof part === 'string').join(' '),
  );
  if (texts.some((text) => RATE_LIMIT_ERROR.test(text))) return { kind: 'throttled' };
  return texts.some((text) => PERMISSION_ERROR.test(text)) ? { kind: 'refused' } : null;
}
