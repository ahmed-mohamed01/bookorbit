import { BOOK_REQUEST_DOWNLOAD_QUEUED } from '../book-request-events.service';
import type { BookRequestDownloadRow } from '../../../db/schema';
import { LateCompletionSweepService } from './late-completion-sweep.service';

function failed(id: number, requestId: number, clientKey: string, downloadClientId = 4): BookRequestDownloadRow {
  return { id, requestId, clientKey, downloadClientId, status: 'failed' } as BookRequestDownloadRow;
}

function setup(candidates: BookRequestDownloadRow[], states: Record<string, string>) {
  const downloads = {
    findLateCompletionCandidates: vi.fn().mockResolvedValue(candidates),
    reviveFailedAttempt: vi.fn().mockResolvedValue(true),
  };
  const adapter = {
    status: vi.fn((keys: string[]) =>
      Promise.resolve(
        keys
          .filter((key) => states[key.toLowerCase()] !== undefined)
          .map((key) => ({ clientKey: key.toUpperCase(), state: states[key.toLowerCase()] })),
      ),
    ),
  };
  const clients = { resolveConfig: vi.fn((id: number) => Promise.resolve({ id, adapterType: 'qbittorrent' })) };
  const registry = { require: vi.fn().mockReturnValue(adapter) };
  const gateway = { emitChanged: vi.fn() };
  const events = { emit: vi.fn() };
  const service = new LateCompletionSweepService(downloads as never, clients as never, registry as never, gateway as never, events as never);
  return { service, downloads, adapter, clients, gateway, events };
}

describe('LateCompletionSweepService', () => {
  it('puts a failed attempt the client has since finished back in flight and wakes the poll', async () => {
    const { service, downloads, gateway, events } = setup([failed(11, 7, 'aaa'), failed(12, 8, 'bbb')], { aaa: 'completed', bbb: 'downloading' });

    await expect(service.sweep()).resolves.toBe(1);

    expect(downloads.reviveFailedAttempt).toHaveBeenCalledTimes(1);
    expect(downloads.reviveFailedAttempt).toHaveBeenCalledWith(11, 7);
    expect(gateway.emitChanged).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith(BOOK_REQUEST_DOWNLOAD_QUEUED);
  });

  it('leaves attempts alone that the client no longer has or still reports failed', async () => {
    const { service, downloads, gateway, events } = setup([failed(11, 7, 'aaa'), failed(12, 8, 'bbb')], { bbb: 'failed' });

    await expect(service.sweep()).resolves.toBe(0);

    expect(downloads.reviveFailedAttempt).not.toHaveBeenCalled();
    expect(gateway.emitChanged).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('revives one attempt per request when two of its failed attempts finished', async () => {
    const { service, downloads } = setup([failed(12, 7, 'bbb'), failed(11, 7, 'aaa')], { aaa: 'completed', bbb: 'completed' });

    await expect(service.sweep()).resolves.toBe(1);

    expect(downloads.reviveFailedAttempt).toHaveBeenCalledTimes(1);
    expect(downloads.reviveFailedAttempt).toHaveBeenCalledWith(12, 7);
  });

  it('does not count an attempt whose request moved on before the revive', async () => {
    const { service, downloads, events } = setup([failed(11, 7, 'aaa')], { aaa: 'completed' });
    downloads.reviveFailedAttempt.mockResolvedValue(false);

    await expect(service.sweep()).resolves.toBe(0);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('asks each client once and keeps going past one that cannot be reached', async () => {
    const { service, downloads, adapter, clients } = setup([failed(11, 7, 'aaa', 4), failed(12, 8, 'bbb', 5), failed(13, 9, 'ccc', 4)], {
      aaa: 'completed',
      bbb: 'completed',
      ccc: 'completed',
    });
    clients.resolveConfig.mockImplementation((id: number) =>
      id === 5 ? Promise.reject(new Error('client deleted')) : Promise.resolve({ id, adapterType: 'qbittorrent' }),
    );

    await expect(service.sweep()).resolves.toBe(2);

    expect(adapter.status).toHaveBeenCalledTimes(1);
    expect(adapter.status).toHaveBeenCalledWith(['aaa', 'ccc'], expect.objectContaining({ id: 4 }));
    expect(downloads.reviveFailedAttempt.mock.calls.map(([id]) => id)).toEqual([11, 13]);
  });

  it('leaves a cloud client alone, which reports downloads finished before they are fetched', async () => {
    const { service, downloads, adapter } = setup([failed(11, 7, 'aaa')], { aaa: 'completed' });
    Object.assign(adapter, { stage: vi.fn() });

    await expect(service.sweep()).resolves.toBe(0);
    expect(adapter.status).not.toHaveBeenCalled();
    expect(downloads.reviveFailedAttempt).not.toHaveBeenCalled();
  });

  it('does not query clients when nothing is a candidate', async () => {
    const { service, clients } = setup([], {});

    await expect(service.sweep()).resolves.toBe(0);
    expect(clients.resolveConfig).not.toHaveBeenCalled();
  });
});
