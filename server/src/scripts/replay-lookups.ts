import { audibleApiOrigin } from '../common/utils/metadata-provider-hosts.utils';
import type { AudibleSimilarClient } from '../modules/recommendations/providers/audible-similar.client';
import { DiscoverSourceError } from '../modules/recommendations/providers/discover-source';

export type AudibleLookups = Pick<AudibleSimilarClient, 'products' | 'search' | 'similar' | 'seriesBooks'>;

const AUDIBLE_HOST = 'api.audible.';
const REFUSED_STATUSES = [401, 403];

/** Lets requests to Audible's catalog through and refuses every other. */
export function onlyAudible(send: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    // Gives a known store's own address, or another when the store is unknown.
    const store = audibleApiOrigin(url.hostname.slice(AUDIBLE_HOST.length));
    if (url.origin === store) return send(input, init);
    return Promise.reject(new Error('This run may only ask Audible'));
  };
}

/** Asks Audible for what is not saved, each lookup once at a time. After a refusal it asks for nothing more. */
export function liveAudible(client: AudibleLookups) {
  const asked = new Map<string, number>();
  const running = new Map<string, Promise<unknown>>();
  let refusal: DiscoverSourceError | null = null;
  const ask = <T>(kind: string, key: string, send: () => Promise<T>): Promise<T> => {
    if (refusal) return Promise.reject(refusal);
    const id = `${kind}:${key}`;
    const known = running.get(id) as Promise<T> | undefined;
    if (known) return known;
    asked.set(kind, (asked.get(kind) ?? 0) + 1);
    const answer = send()
      .catch((error: unknown) => {
        if (error instanceof DiscoverSourceError && (error.throttled || REFUSED_STATUSES.includes(error.status ?? 0))) refusal = error;
        throw error;
      })
      .finally(() => running.delete(id));
    running.set(id, answer);
    return answer;
  };
  const lookups: AudibleLookups = {
    products: (asins, domain) => ask('products', `${domain}:${asins.join(',')}`, () => client.products(asins, domain)),
    search: (title, author, domain) => ask('search', `${domain}:${title}:${author}`, () => client.search(title, author, domain)),
    similar: (asin, domain) => ask('similar', `${domain}:${asin}`, () => client.similar(asin, domain)),
    seriesBooks: (asin, domain) => ask('series', `${domain}:${asin}`, () => client.seriesBooks(asin, domain)),
  };
  return {
    client: lookups,
    asked: () => Object.fromEntries(asked),
    /** Stops a run that Audible refused, so that nothing is reported from half the answers. */
    check: () => {
      if (refusal) throw new Error(`Audible refused a lookup (${refusal.message}), so the run stopped. What it had answered is kept.`);
    },
  };
}
