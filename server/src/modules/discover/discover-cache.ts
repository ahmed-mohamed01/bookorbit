import { DISCOVER_CACHE_TTL_MS } from './discover.constants';

export type DiscoverCacheKind = 'match' | 'similar' | 'series';

export interface DiscoverCache {
  get<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined>;
  set(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void>;
}

export class MemoryDiscoverCache implements DiscoverCache {
  private readonly entries = new Map<string, { value: unknown; expiresAt: number }>();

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

  set(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void> {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt > now) break;
      this.entries.delete(id);
    }

    const id = JSON.stringify([kind, domain, key]);
    this.entries.delete(id);
    this.entries.set(id, { value, expiresAt: now + DISCOVER_CACHE_TTL_MS });
    return Promise.resolve();
  }
}
