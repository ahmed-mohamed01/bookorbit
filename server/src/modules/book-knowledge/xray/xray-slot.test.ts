import { XraySlot } from './xray-slot';

it('second acquire waits for release', async () => {
  const slot = new XraySlot();
  const first = await slot.acquire();
  expect(slot.busy()).toBe(true);
  const entered = vi.fn<() => void>();
  const second = slot.acquire().then((release) => {
    entered();
    return release;
  });
  await Promise.resolve();
  expect(entered).not.toHaveBeenCalled();
  first();
  expect(slot.busy()).toBe(true);
  const release = await second;
  first();
  expect(slot.busy()).toBe(true);
  release();
  expect(slot.busy()).toBe(false);
});

it('admits waiters in acquisition order', async () => {
  const slot = new XraySlot();
  const first = await slot.acquire();
  const second = slot.acquire();
  const entered = vi.fn<() => void>();
  const third = slot.acquire().then((release) => {
    entered();
    return release;
  });
  first();
  const release = await second;
  expect(entered).not.toHaveBeenCalled();
  release();
  (await third)();
  expect(slot.busy()).toBe(false);
});
