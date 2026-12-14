import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { BrowseSettingsRepository } from './browse-settings.repository';

function setup() {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const repository = new BrowseSettingsRepository(drizzle({ client: { query } as never }));
  return { query, repository };
}

describe('BrowseSettingsRepository', () => {
  it('returns defaults without writing when the reader has no row', async () => {
    const { query, repository } = setup();
    await expect(repository.get(7)).resolves.toEqual({ sourcesOff: [], awardsOff: [], pageSize: 20, libraryId: null });
    expect(query.mock.calls).toEqual([
      [expect.objectContaining({ text: expect.stringMatching(/^select .* from "discover_browse_settings" where .*"user_id" = \$1$/) }), [7]],
    ]);
  });

  it('normalizes saved values when reading', async () => {
    const { query, repository } = setup();
    query.mockResolvedValueOnce({ rows: [[['npr', 'unknown'], ['removed'], 30, 7]] });
    await expect(repository.get(42)).resolves.toEqual({ sourcesOff: ['npr'], awardsOff: [], pageSize: 20, libraryId: 7 });
  });

  it('normalizes settings before upserting one row keyed by the reader', async () => {
    const { query, repository } = setup();
    await expect(
      repository.save(42, { sourcesOff: ['guardian', 'unknown'], awardsOff: ['hugo', 'unknown'], pageSize: 30, libraryId: null }),
    ).resolves.toEqual({ sourcesOff: ['guardian'], awardsOff: ['hugo'], pageSize: 20, libraryId: null });
    expect(query).toHaveBeenCalledTimes(1);
    const [{ text }, params] = query.mock.calls[0];
    expect(text).toMatch(/^insert into "discover_browse_settings" .* on conflict \("user_id"\) do update set /);
    expect(text).toMatch(/do update set "sources_off" = .*"awards_off" = .*"page_size" = .*"library_id" = .*"updated_at" = /);
    expect(params).toEqual([42, '{"guardian"}', '{"hugo"}', 20, null, expect.any(String), '{"guardian"}', '{"hugo"}', 20, null, expect.any(String)]);
  });
});
