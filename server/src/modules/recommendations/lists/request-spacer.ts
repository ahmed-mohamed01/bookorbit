export interface ListClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const SYSTEM_CLOCK: ListClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Sends one request at a time, each a fixed time after the last one ended. */
export class RequestSpacer {
  private queue: Promise<unknown> = Promise.resolve();
  private nextAt = 0;

  constructor(
    private readonly spacingMs: number,
    private readonly clock: ListClock = SYSTEM_CLOCK,
  ) {}

  /** The guard runs before and after the wait, so a request that may no longer be sent neither waits nor goes out. */
  run<T>(request: () => Promise<T>, guard: () => void = () => undefined): Promise<T> {
    const turn = this.queue.then(async () => {
      guard();
      const wait = Math.min(this.nextAt - this.clock.now(), this.spacingMs);
      if (wait > 0) {
        await this.clock.sleep(wait);
        guard();
      }
      try {
        return await request();
      } finally {
        this.nextAt = this.clock.now() + this.spacingMs;
      }
    });
    this.queue = turn.catch(() => undefined);
    return turn;
  }
}
