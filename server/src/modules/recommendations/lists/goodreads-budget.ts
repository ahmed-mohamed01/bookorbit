import { DiscoverSourceError } from '../providers/discover-source';
import { GOODREADS_BUDGET_WINDOW_MS, GOODREADS_REQUEST_SPACING_MS, GOODREADS_REQUESTS_PER_DAY, GOODREADS_STOP_MS } from './list.config';
import { LIST_DAY_MS, LIST_TIMEOUT_MS } from './list.config';
import type { ListStoreRepository } from './list-store.repository';
import { RequestSpacer, SYSTEM_CLOCK } from './request-spacer';
import type { ListClock } from './request-spacer';

export interface GoodreadsBudgetState {
  sentAt: number[];
  stoppedUntil: number;
  refusals?: number[];
  disabledUntil?: number;
  nextAt?: number;
}

export function goodreadsRequestBlock(state: GoodreadsBudgetState, now: number, dailyLimit = GOODREADS_REQUESTS_PER_DAY): string | undefined {
  if (now < Math.max(state.disabledUntil ?? 0, state.stoppedUntil)) return 'Goodreads is paused after it refused a request';
  if (state.sentAt.filter((at) => at > now - GOODREADS_BUDGET_WINDOW_MS).length >= dailyLimit) return 'Goodreads daily budget is spent';
}

/** What Discover may ask of Goodreads, shared by every caller. One instance serves the whole server. */
export class GoodreadsBudget {
  private readonly spacer: RequestSpacer;
  private sentAt: number[];
  private stoppedUntil: number;
  private refusals: number[];
  private disabledUntil: number;

  constructor(
    private readonly clock: ListClock = SYSTEM_CLOCK,
    /** An earlier `state()`, so that a restart does not lift a stop. */
    saved: GoodreadsBudgetState = { sentAt: [], stoppedUntil: 0 },
    private readonly persistence?: Pick<ListStoreRepository, 'withBudget'>,
    private readonly dailyLimit = GOODREADS_REQUESTS_PER_DAY,
  ) {
    // The persisted reservation enforces spacing after checking whether requests are allowed.
    this.spacer = new RequestSpacer(persistence ? 0 : GOODREADS_REQUEST_SPACING_MS, clock);
    this.sentAt = [...saved.sentAt];
    this.stoppedUntil = saved.stoppedUntil;
    this.refusals = saved.refusals ?? [];
    this.disabledUntil = saved.disabledUntil ?? 0;
  }

  run<T>(request: () => Promise<T>): Promise<T> {
    if (this.persistence) return this.spacer.run(() => this.runPersisted(request, this.persistence!));
    return this.spacer.run(
      () => {
        this.sentAt.push(this.clock.now());
        return request();
      },
      () => this.assertOpen(),
    );
  }

  /** Goodreads refused a request, so nothing more is sent for a day. */
  stop(): void {
    this.stoppedUntil = this.clock.now() + GOODREADS_STOP_MS;
    this.refusals = [...this.refusals.filter((at) => at > this.clock.now() - 7 * LIST_DAY_MS), this.clock.now()];
    if (this.refusals.length >= 2) this.disabledUntil = this.clock.now() + 30 * LIST_DAY_MS;
  }

  state(): GoodreadsBudgetState {
    return {
      sentAt: [...this.sentAt],
      stoppedUntil: this.stoppedUntil,
      ...(this.refusals.length ? { refusals: [...this.refusals] } : {}),
      ...(this.disabledUntil ? { disabledUntil: this.disabledUntil } : {}),
    };
  }

  private assertOpen(): void {
    const now = this.clock.now();
    const block = goodreadsRequestBlock(this.state(), now, this.dailyLimit);
    if (block) throw new DiscoverSourceError(block, 'source', true);
    this.sentAt = this.sentAt.filter((at) => at > now - GOODREADS_BUDGET_WINDOW_MS);
  }

  private async runPersisted<T>(request: () => Promise<T>, persistence: Pick<ListStoreRepository, 'withBudget'>): Promise<T> {
    let reserved = 0;
    while (!reserved) {
      const now = this.clock.now();
      const next = await persistence.withBudget((saved) => {
        const budget = new GoodreadsBudget(this.clock, saved);
        budget.assertOpen();
        if (saved?.nextAt && saved.nextAt > now) return { state: saved, result: saved.nextAt };
        budget.sentAt.push(now);
        this.refusals = budget.refusals;
        this.disabledUntil = budget.disabledUntil;
        this.stoppedUntil = budget.stoppedUntil;
        reserved = now + LIST_TIMEOUT_MS + GOODREADS_REQUEST_SPACING_MS;
        return { state: { ...budget.state(), nextAt: reserved }, result: 0 };
      });
      if (next) await this.clock.sleep(next - now);
    }
    try {
      return await request();
    } finally {
      await persistence.withBudget((saved) => ({
        state:
          saved?.nextAt === reserved
            ? { ...this.state(), sentAt: saved.sentAt, nextAt: this.clock.now() + GOODREADS_REQUEST_SPACING_MS }
            : (saved ?? this.state()),
        result: undefined,
      }));
    }
  }
}
