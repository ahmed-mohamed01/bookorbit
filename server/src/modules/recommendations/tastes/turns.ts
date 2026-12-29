import { setImmediate as nextTurn } from 'node:timers/promises';

/** The longest a run of comparisons holds the event loop. */
const TURN_MS = 10;

/** Lets other work run once a stretch of comparisons has held the event loop long enough. */
export class Turns {
  private startedAt = performance.now();

  async yield(): Promise<void> {
    if (performance.now() - this.startedAt < TURN_MS) return;
    await nextTurn();
    this.startedAt = performance.now();
  }
}
