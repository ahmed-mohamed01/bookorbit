import { DAY_MS, DISCOVER_CACHE_TTL_MS, DISCOVER_EMPTY_CACHE_TTL_MS, DISCOVER_READER_TITLE_TTL_MS } from './discover.constants';

export interface LongTextField {
  list: string;
  field: string;
  minLength: number;
}

export type DiscoverCacheKind =
  | 'match'
  | 'similar'
  | 'audible-releases'
  | 'series'
  | 'titles'
  | 'goodreads-work'
  | 'goodreads-similar'
  | 'opinion-sources'
  | 'opinion-summary'
  | 'npr-writeup'
  | 'npr-year'
  | 'opinion-sentiment'
  | 'opinion-warm'
  | 'feel'
  | 'goodreads-lists'
  | 'goodreads-list'
  | 'todays-pick'
  | 'web-lists';

/**
 * Kinds kept until they are replaced: the daily purge leaves them, and a read finds them at any age. Their own
 * services fetch them again in the background and overwrite a copy only when the new fetch succeeds.
 */
export const KEPT_CACHE_KINDS = [
  'opinion-sources',
  'opinion-summary',
  'opinion-sentiment',
  'npr-writeup',
  'npr-year',
  'feel',
  'todays-pick',
  'web-lists',
] as const satisfies readonly DiscoverCacheKind[];
/** Long enough to never lapse, short enough that a date counted back from now stays valid. */
const KEPT_TTL_MS = 100 * 365 * 24 * 60 * 60 * 1000;

/**
 * Kinds whose found answers are kept for good, as a book's details do not change; a "not found" (often a title
 * withdrawn from the store) is asked for again after 30 days, and the daily purge removes only those.
 */
export const KEPT_FOUND_CACHE_KINDS = ['titles'] as const satisfies readonly DiscoverCacheKind[];

function keepsFound(kind: DiscoverCacheKind): boolean {
  return (KEPT_FOUND_CACHE_KINDS as readonly DiscoverCacheKind[]).includes(kind);
}

export function isKeptCacheKind(kind: DiscoverCacheKind): boolean {
  return (KEPT_CACHE_KINDS as readonly DiscoverCacheKind[]).includes(kind);
}

export interface DiscoverCache {
  get<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined>;
  getMany<T>(kind: DiscoverCacheKind, domain: string, keys: string[]): Promise<Map<string, T>>;
  set(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void>;
  setMany(kind: DiscoverCacheKind, domain: string, values: ReadonlyMap<string, unknown>): Promise<void>;
}

export function longestTtlMs(kind: DiscoverCacheKind): number {
  if (kind === 'audible-releases') return DAY_MS;
  if (kind === 'todays-pick') return 3 * DAY_MS;
  if (isKeptCacheKind(kind) || keepsFound(kind)) return KEPT_TTL_MS;
  return kind === 'goodreads-work' || kind === 'goodreads-similar' || kind === 'goodreads-lists' || kind === 'goodreads-list'
    ? DISCOVER_READER_TITLE_TTL_MS
    : DISCOVER_CACHE_TTL_MS;
}

/** An empty answer can be a passing fault at the source, so it is asked for again sooner. */
export function cacheTtlMs(kind: DiscoverCacheKind, value: unknown): number {
  const empty = value === null || (Array.isArray(value) && value.length === 0);
  if (kind === 'audible-releases' && value === null) return 15 * 60_000;
  if (empty && keepsFound(kind)) return DISCOVER_READER_TITLE_TTL_MS;
  return empty && (kind === 'match' || kind === 'similar' || kind === 'goodreads-lists' || kind === 'goodreads-list')
    ? DISCOVER_EMPTY_CACHE_TTL_MS
    : longestTtlMs(kind);
}

export class MemoryDiscoverCache implements DiscoverCache {
  private readonly entries = new Map<string, { value: unknown; expiresAt: number }>();
  private readonly due = new Map<string, { domain: string; key: string; value: unknown; at: number }>();

  get<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined> {
    const id = JSON.stringify([kind, domain, key]);
    const entry = this.entries.get(id);
    if (!entry) return Promise.resolve(undefined);
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(id);
      return Promise.resolve(undefined);
    }
    return Promise.resolve(entry.value as T);
  }

  async getMany<T>(kind: DiscoverCacheKind, domain: string, keys: string[]): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    for (const key of keys) {
      const value = await this.get<T>(kind, domain, key);
      if (value !== undefined) found.set(key, value);
    }
    return found;
  }

  /** As DiscoverStoreRepository.getManyEmptied, for tests. */
  async getManyEmptied<T>(kind: DiscoverCacheKind, domain: string, keys: string[], paths: readonly (readonly string[])[]): Promise<Map<string, T>> {
    const found = await this.getMany<T>(kind, domain, keys);
    for (const [key, value] of found) found.set(key, emptyPaths(value, paths));
    return found;
  }

  /** As DiscoverStoreRepository.keysWithAny, for tests. */
  async keysWithAny(kind: DiscoverCacheKind, domain: string, keys: string[], paths: readonly (readonly string[])[]): Promise<Set<string>> {
    const at = (value: unknown, path: readonly string[]) =>
      path.reduce<unknown>((parent, step) => (parent as Record<string, unknown> | null)?.[step], value);
    const found = await this.getMany<unknown>(kind, domain, keys);
    return new Set([...found].flatMap(([key, value]) => (paths.some((path) => at(value, path) !== undefined) ? [key] : [])));
  }

  /** As DiscoverStoreRepository.keysWithLongText, for tests. */
  async keysWithLongText(kind: DiscoverCacheKind, domain: string, keys: string[], { list, field, minLength }: LongTextField): Promise<Set<string>> {
    const found = await this.getMany<Record<string, unknown> | null>(kind, domain, keys);
    const matching = new Set<string>();
    for (const [key, row] of found) {
      const items = row?.[list];
      if (!Array.isArray(items)) continue;
      const hasLongText = items.some((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
        const text = (item as Record<string, unknown>)[field];
        return typeof text === 'string' && text.length >= minLength;
      });
      if (hasLongText) matching.add(key);
    }
    return matching;
  }

  /** As DiscoverStoreRepository.keysAfter, for tests. */
  keysAfter(kind: DiscoverCacheKind, domain: string, after: string, limit: number): Promise<string[]> {
    return Promise.resolve(
      this.keysOf(kind, domain)
        .filter((key) => key > after)
        .sort()
        .slice(0, limit),
    );
  }

  /** As DiscoverStoreRepository.countKeys, for tests. */
  countKeys(kind: DiscoverCacheKind, domain: string): Promise<number> {
    return Promise.resolve(this.keysOf(kind, domain).length);
  }

  /** As DiscoverStoreRepository.addDue, for tests. */
  addDue(kind: DiscoverCacheKind, domain: string, key: string, value: unknown, at: Date): Promise<void> {
    const id = JSON.stringify([kind, domain, key]);
    if (!this.due.has(id)) this.due.set(id, { domain: `${kind}:${domain}`, key, value, at: at.getTime() });
    return Promise.resolve();
  }

  /** As DiscoverStoreRepository.nextDue, for tests. */
  nextDue<T>(kind: DiscoverCacheKind, domain: string, now: Date): Promise<{ key: string; value: T } | undefined> {
    let next: { key: string; value: unknown; at: number } | undefined;
    for (const row of this.due.values()) {
      if (row.domain === `${kind}:${domain}` && row.at <= now.getTime() && (!next || row.at < next.at)) next = row;
    }
    return Promise.resolve(next && { key: next.key, value: next.value as T });
  }

  /** As DiscoverStoreRepository.putOffDue, for tests. */
  putOffDue(kind: DiscoverCacheKind, domain: string, key: string, value: unknown, at: Date): Promise<void> {
    const row = this.due.get(JSON.stringify([kind, domain, key]));
    if (row) Object.assign(row, { value, at: at.getTime() });
    return Promise.resolve();
  }

  /** As DiscoverStoreRepository.removeDue, for tests. */
  removeDue(kind: DiscoverCacheKind, domain: string, key: string): Promise<void> {
    this.due.delete(JSON.stringify([kind, domain, key]));
    return Promise.resolve();
  }

  private keysOf(kind: DiscoverCacheKind, domain: string): string[] {
    return [...this.entries.keys()].flatMap((id) => {
      const [savedKind, savedDomain, key] = JSON.parse(id) as [string, string, string];
      return savedKind === kind && savedDomain === domain ? [key] : [];
    });
  }

  set(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void> {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(id);
    }

    const id = JSON.stringify([kind, domain, key]);
    this.entries.delete(id);
    this.entries.set(id, { value, expiresAt: now + cacheTtlMs(kind, value) });
    return Promise.resolve();
  }

  async setMany(kind: DiscoverCacheKind, domain: string, values: ReadonlyMap<string, unknown>): Promise<void> {
    for (const [key, value] of values) await this.set(kind, domain, key, value);
  }
}

function emptyPaths<T>(value: T, paths: readonly (readonly string[])[]): T {
  const copy = structuredClone(value) as unknown;
  for (const path of paths) {
    let parent = copy as Record<string, unknown> | null;
    for (const step of path.slice(0, -1)) parent = parent && typeof parent[step] === 'object' ? (parent[step] as Record<string, unknown>) : null;
    const last = path.at(-1)!;
    if (parent && last in parent) parent[last] = [];
  }
  return copy as T;
}
