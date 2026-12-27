import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { OpinionWarmRepository } from './opinion-warm.repository';

describe('OpinionWarmRepository', () => {
  it('projects opinion fields in recent-reader order and skips unreadable saved pages', async () => {
    const sections = [{ kind: 'for_you', items: [{ title: 'A book', authors: ['An author'], audibleId: 'B012345678' }] }];
    const query = vi
      .fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>()
      .mockResolvedValue({ rows: [[sections], [null], [[]]] });
    const repository = new OpinionWarmRepository(drizzle({ client: { query } as never }));
    const since = new Date('2026-11-13T12:00:00Z');
    expect(await repository.savedPages(since, 50)).toEqual([sections, []]);
    const [{ text }, params] = query.mock.calls[0];
    const statement = text.replace(/\s+/g, ' ');
    expect(statement).toContain("'kind', section->'kind'");
    expect(statement).toContain("'title', item->'title', 'authors', item->'authors', 'audibleId', item->'audibleId'");
    expect(statement).toContain(
      'from "discover_user_state" where ("discover_user_state"."sections" is not null and "discover_user_state"."last_viewed_at" > $1) order by "discover_user_state"."last_viewed_at" desc limit $2',
    );
    expect(params).toEqual([since.toISOString(), 50]);
  });
});
