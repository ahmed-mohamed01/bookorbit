import { describe, expect, it } from 'vitest';

import { listInterval, listYears } from './list-schedule';
import { LIST_DAY_MS, PAST_LIST_INTERVAL_MS } from './list.config';

describe('list schedule', () => {
  it('keeps every year back to the first one each source published, newest first', () => {
    const { npr, choice } = listYears(new Date('2026-12-13'));
    expect(npr[0]).toBe(2026);
    expect(npr.at(-1)).toBe(2013);
    expect(npr).toHaveLength(14);
    expect(choice[0]).toBe(2026);
    expect(choice.at(-1)).toBe(2009);
  });

  it('asks for the current year often and for past years once a quarter', () => {
    expect(listInterval(2026, new Date('2026-12-13'))).toBe(7 * LIST_DAY_MS);
    expect(listInterval(2026, new Date('2026-06-01'))).toBe(30 * LIST_DAY_MS);
    expect(listInterval(2019, new Date('2026-06-01'))).toBe(PAST_LIST_INTERVAL_MS);
  });
});
