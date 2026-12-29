import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { DiscoverCache, DiscoverCacheKind } from '../modules/recommendations/discover-cache';

/**
 * Keeps source answers as files, so a repeated run of the preview asks for nothing twice. Nothing expires, since runs are
 * compared with each other. Delete the directory for fresh answers.
 */
export class FileDiscoverCache implements DiscoverCache {
  constructor(
    private readonly directory: string,
    private readonly fallback?: Pick<DiscoverCache, 'get' | 'getMany'>,
  ) {}

  async get<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined> {
    const value = await this.read<T>(kind, domain, key);
    return value === undefined ? this.fallback?.get<T>(kind, domain, key) : value;
  }

  private async read<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined> {
    let text: string;
    try {
      text = await readFile(this.path(kind, domain, key), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      return (JSON.parse(text) as { value: T }).value;
    } catch {
      return undefined;
    }
  }

  async getMany<T>(kind: DiscoverCacheKind, domain: string, keys: string[]): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    const missing: string[] = [];
    for (const key of keys) {
      const value = await this.read<T>(kind, domain, key);
      if (value !== undefined) found.set(key, value);
      else missing.push(key);
    }
    if (this.fallback && missing.length) {
      for (const [key, value] of await this.fallback.getMany<T>(kind, domain, missing)) found.set(key, value);
    }
    return found;
  }

  async set(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void> {
    const path = this.path(kind, domain, key);
    const partial = `${path}.${randomUUID()}.tmp`;
    await mkdir(this.directory, { recursive: true });
    // A run stopped halfway must not leave half an answer under the real name.
    await writeFile(partial, JSON.stringify({ kind, domain, key, value }));
    await rename(partial, path);
  }

  async setMany(kind: DiscoverCacheKind, domain: string, values: ReadonlyMap<string, unknown>): Promise<void> {
    for (const [key, value] of values) await this.set(kind, domain, key, value);
  }

  /** Hashed, so no key can name a path. */
  private path(kind: DiscoverCacheKind, domain: string, key: string): string {
    const name = createHash('sha256')
      .update(JSON.stringify([kind, domain, key]))
      .digest('hex');
    return join(this.directory, `${name}.json`);
  }
}

export interface KeptAnswer {
  kind: DiscoverCacheKind;
  domain: string;
  key: string;
  value: unknown;
}

/** Every answer in the directory. */
export async function* keptAnswers(directory: string): AsyncGenerator<KeptAnswer> {
  for (const name of (await readdir(directory)).sort()) {
    if (name.endsWith('.json')) yield JSON.parse(await readFile(join(directory, name), 'utf8')) as KeptAnswer;
  }
}
