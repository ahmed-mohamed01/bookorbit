import { BookRequestCompanionLinkService } from './book-request-companion-link.service';

function setup(partner: { status: string; matchedBookId?: number | null } | undefined, placement?: { status: string; libraryId: number }) {
  const repo = {
    findById: vi.fn().mockResolvedValue(partner ? { request: { id: 41, ...partner } } : undefined),
    linkCompanions: vi.fn().mockResolvedValue(true),
    findBookPlacement: vi.fn().mockResolvedValue(placement),
  };
  return { service: new BookRequestCompanionLinkService(repo as never), repo };
}

describe('BookRequestCompanionLinkService', () => {
  it.each(['pending', 'approved', 'downloading', 'needs_review'])('pairs with a %s partner', async (status) => {
    const { service, repo } = setup({ status });
    await expect(service.linkToLivePartner(100, 41)).resolves.toBe(true);
    expect(repo.linkCompanions).toHaveBeenCalledWith(100, 41);
  });

  it.each(['available', 'failed', 'cancelled', 'rejected'])('leaves a %s partner alone', async (status) => {
    const { service, repo } = setup({ status });
    await expect(service.linkToLivePartner(100, 41)).resolves.toBe(false);
    expect(repo.linkCompanions).not.toHaveBeenCalled();
  });

  it('leaves a partner that no longer exists alone', async () => {
    const { service, repo } = setup(undefined);
    await expect(service.linkToLivePartner(100, 41)).resolves.toBe(false);
    expect(repo.linkCompanions).not.toHaveBeenCalled();
  });

  it('reports the book a landed request became, and nothing for one still in flight', async () => {
    await expect(setup({ status: 'available', matchedBookId: 66 }).service.findLandedBook(41)).resolves.toBe(66);
    await expect(setup({ status: 'downloading', matchedBookId: null }).service.findLandedBook(41)).resolves.toBeNull();
    await expect(setup(undefined).service.findLandedBook(41)).resolves.toBeNull();
  });

  it('lets a request join only a present book in the library it is headed for', async () => {
    await expect(setup(undefined, { status: 'present', libraryId: 2 }).service.canJoin(55, 2)).resolves.toBe(true);
    await expect(setup(undefined, { status: 'present', libraryId: 3 }).service.canJoin(55, 2)).resolves.toBe(false);
    await expect(setup(undefined, { status: 'present', libraryId: 3 }).service.canJoin(55, null)).resolves.toBe(true);
    await expect(setup(undefined, { status: 'missing', libraryId: 2 }).service.canJoin(55, 2)).resolves.toBe(false);
    await expect(setup(undefined).service.canJoin(55, 2)).resolves.toBe(false);
  });
});
