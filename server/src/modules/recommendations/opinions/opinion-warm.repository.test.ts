import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { OpinionWarmRepository } from './opinion-warm.repository';

describe('OpinionWarmRepository', () => {
  it('reads saved pages of recent readers, newest first, and skips an unreadable one', async () => {
    const sections = [{ id: 'for-you', kind: 'for_you', title: 'For you', items: [] }];
    const query = vi
      .fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>()
      .mockResolvedValue({ rows: [[JSON.stringify(sections)], ['{broken'], ['{}']] });
    const repository = new OpinionWarmRepository(drizzle({ client: { query } as never }));
    const since = new Date('2026-11-13T12:00:00Z');
    expect(await repository.savedPages(since, 50)).toEqual([sections]);
    const [{ text }, params] = query.mock.calls[0];
    expect(text.replace(/\s+/g, ' ')).toBe(
      'select "sections" from "discover_user_state" where ("discover_user_state"."sections" is not null and "discover_user_state"."last_viewed_at" > $1) order by "discover_user_state"."last_viewed_at" desc limit $2',
    );
    expect(params).toEqual([since.toISOString(), 50]);
  });
});
