import { readBoundedText, ResponseTooLargeError } from '../../../common/utils/bounded-response';
import { fetchWithThrottle } from '../../metadata-fetch/fetch-with-throttle';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';

export class DiscoverSourceError extends Error {
  override readonly name = 'DiscoverSourceError';

  constructor(
    message: string,
    readonly scope: 'source' | 'lookup',
    /** The source asked for fewer requests, so nothing more may be sent now. */
    readonly throttled = false,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function toSourceError(source: string, error: unknown): DiscoverSourceError {
  if (error instanceof DiscoverSourceError) return error;
  if (error instanceof ResponseTooLargeError) return new DiscoverSourceError(`${source} response exceeds the size limit`, 'lookup');
  if (error instanceof ProviderThrottleError) return new DiscoverSourceError(`${source} returned HTTP 429`, 'source', true);
  return new DiscoverSourceError(`${source} request failed`, 'source');
}

export async function fetchSourceJson(
  source: string,
  url: URL,
  maxBytes: number,
  init: RequestInit & { signal: AbortSignal },
): Promise<Record<string, unknown> | undefined> {
  init.signal.throwIfAborted();
  const response = await fetchWithThrottle(url, init);
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new DiscoverSourceError(`${source} returned HTTP ${response.status}`, response.status >= 500 ? 'source' : 'lookup', false, response.status);
  }

  const text = await readBoundedText(response, maxBytes);
  try {
    return asRecord(JSON.parse(text));
  } catch {
    throw new DiscoverSourceError(`${source} response contains invalid JSON`, 'lookup');
  }
}
