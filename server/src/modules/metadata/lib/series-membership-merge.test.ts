import type { SeriesMembershipService } from '../../../common/services/series-membership.service';
import { normalizeMetadataTextKey } from '../../../common/utils/metadata-text-normalize.utils';
import { persistSeriesMemberships } from './series-membership-merge';

function mockMemberships() {
  const findByBookId = vi.fn().mockResolvedValue([{ seriesId: 7, seriesName: 'First Series', seriesIndex: '1' }]);
  const replaceForBook = vi.fn().mockResolvedValue(undefined);
  const service = { findByBookId, replaceForBook } as unknown as SeriesMembershipService;
  return { service, findByBookId, replaceForBook };
}

describe('persistSeriesMemberships', () => {
  it('replaces memberships when the series is unlocked', async () => {
    const { service, findByBookId, replaceForBook } = mockMemberships();
    const memberships = [{ seriesName: 'Another Series', seriesIndex: null }];

    await persistSeriesMemberships(service, 42, memberships, false);

    expect(findByBookId).not.toHaveBeenCalled();
    expect(replaceForBook).toHaveBeenCalledExactlyOnceWith(42, memberships);
  });

  it('keeps existing memberships and appends unique new names when the series is locked', async () => {
    const { service, findByBookId, replaceForBook } = mockMemberships();
    const addition = { seriesName: 'Another Series', seriesIndex: '3' };

    await persistSeriesMemberships(
      service,
      42,
      [
        { seriesName: ' first  SERIES ', seriesIndex: '2' },
        addition,
        { seriesName: 'ANOTHER\tSERIES', seriesIndex: '4' },
        { seriesName: ' ', seriesIndex: null },
      ],
      true,
      normalizeMetadataTextKey,
    );

    expect(findByBookId).toHaveBeenCalledExactlyOnceWith(42);
    expect(replaceForBook).toHaveBeenCalledExactlyOnceWith(42, [{ seriesName: 'First Series', seriesIndex: '1' }, addition]);
  });

  it('preserves internal whitespace when the identity service is absent', async () => {
    const { service, replaceForBook } = mockMemberships();
    const addition = { seriesName: 'First  Series', seriesIndex: '3' };

    await persistSeriesMemberships(service, 42, [{ seriesName: ' FIRST SERIES ', seriesIndex: '2' }, addition], true);

    expect(replaceForBook).toHaveBeenCalledExactlyOnceWith(42, [{ seriesName: 'First Series', seriesIndex: '1' }, addition]);
  });

  it('leaves locked memberships alone when no new name is present', async () => {
    const { service, replaceForBook } = mockMemberships();

    await persistSeriesMemberships(service, 42, [{ seriesName: 'first series', seriesIndex: '2' }], true);

    expect(replaceForBook).not.toHaveBeenCalled();
  });

  it('resolves when the membership service is absent', async () => {
    await expect(persistSeriesMemberships(undefined, 42, [{ seriesName: 'Another Series', seriesIndex: null }], true)).resolves.toBeUndefined();
  });
});
