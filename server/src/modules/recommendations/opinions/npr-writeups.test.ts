import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import type { NprClient } from '../lists/npr.client';
import { nprBookKey, parseNprWriteups } from './npr-writeups';
import { NprWriteupsService } from './npr-writeups.service';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('NPR write-ups', () => {
  it('keys a book by its title before the subtitle and its first author surname', () => {
    expect(nprBookKey('Crying in H Mart: A Memoir', 'Michelle Zauner')).toBe(nprBookKey('Crying in H Mart', 'Michelle Zauner'));
    expect(nprBookKey('Piranesi (Unabridged)', 'Susanna Clarke')).toBe(nprBookKey('Piranesi', 'Susanna Clarke'));
    expect(nprBookKey('Good Omens', 'Neil Gaiman and Terry Pratchett')).toBe(nprBookKey('Good Omens', 'Neil Gaiman'));
    expect(nprBookKey('Piranesi', 'Susanna Clarke')).not.toBe(nprBookKey('Piranesi', 'Someone Else'));
    expect(nprBookKey('', 'Susanna Clarke')).toBeNull();
  });

  it('keeps apart two volumes of one series that share the title before the subtitle', () => {
    expect(nprBookKey('Dog Man: Grime and Punishment', 'Dav Pilkey')).not.toBe(
      nprBookKey('Dog Man: Twenty Thousand Fleas Under the Sea', 'Dav Pilkey'),
    );
    expect(nprBookKey('Dog Man: Grime and Punishment', 'Dav Pilkey')).not.toBe(nprBookKey('Dog Man', 'Dav Pilkey'));
    expect(nprBookKey('Dog Man: Grime and Punishment', 'Dav Pilkey')).toBe(nprBookKey('Dog Man: Grime and Punishment (Unabridged)', 'Dav Pilkey'));
  });

  it('tells apart authors who share a surname and keys a suffixed name on the surname', () => {
    expect(nprBookKey('Home', 'Ann Smith')).not.toBe(nprBookKey('Home', 'Zadie Smith'));
    expect(nprBookKey('Kindred', 'Octavia E. Butler')).toBe(nprBookKey('Kindred', 'Octavia Butler'));
    expect(nprBookKey('Strength to Love', 'Martin Luther King Jr.')).toBe(nprBookKey('Strength to Love', 'Martin Luther King'));
  });

  it('leaves out an adaptation or graphic novel that would share the original book key', () => {
    const entry = {
      id: 1,
      title: 'Kindred: A Graphic Novel Adaptation',
      author: 'Octavia E. Butler, Damian Duffy and John Jennings',
      text: 'Drawn.',
    };
    const parsed = parseNprWriteups(
      [entry, { ...entry, id: 2, title: 'Fahrenheit 451: The Authorized Adaptation', author: 'Ray Bradbury and Tim Hamilton' }],
      2020,
    );
    expect(parsed.size).toBe(0);
  });

  it('reads a detail file as an array or an object, strips markup keeping paragraph breaks and skips entries without text or an id', () => {
    const entry = {
      id: 3,
      title: 'Piranesi',
      author: 'Susanna Clarke',
      reviewers: ['A', ' B '],
      text: '<p>Strange &amp;   <em>beguiling</em>.</p><p>Read it.</p>',
    };
    const parsed = parseNprWriteups(
      { 3: entry, 4: { ...entry, id: 4, title: 'No Text', text: '' }, 5: { ...entry, id: '5', title: 'Bad Id' } },
      2020,
    );
    expect([...parsed.values()]).toEqual([{ year: 2020, id: 3, text: 'Strange & beguiling.\n\nRead it.', reviewers: ['A', 'B'] }]);
    expect(parseNprWriteups([entry], 2020).size).toBe(1);
    expect(parseNprWriteups(null, 2020).size).toBe(0);
  });
});

describe('NprWriteupsService', () => {
  const now = Date.UTC(2026, 5, 1);
  const make = (detail: NprClient['detail']) => {
    const cache = new MemoryDiscoverCache();
    const service = new NprWriteupsService({ detail } as NprClient, cache as unknown as DiscoverStoreRepository, { nodeEnv: 'test' });
    return { service, cache };
  };

  it('fetches never-fetched years newest first, then waits until a year is due again', async () => {
    const detail = vi.fn<NprClient['detail']>().mockResolvedValue([]);
    const { service } = make(detail);
    vi.useFakeTimers({ now });
    try {
      expect(await service.refreshDue(now)).toBe(2026);
      expect(await service.refreshDue(now)).toBe(2025);
      for (let year = 2024; year >= 2013; year--) await service.refreshDue(now);
      expect(await service.refreshDue(now)).toBeNull();
      // The current year comes round weekly, past years every two weeks.
      expect(await service.refreshDue(now + 8 * DAY_MS)).toBe(2026);
      expect(await service.refreshDue(now + 8 * DAY_MS)).toBeNull();
      expect(await service.refreshDue(now + 13 * DAY_MS)).toBeNull();
      vi.setSystemTime(now + 15 * DAY_MS);
      // The past years have waited longest and come round newest first, then the current year.
      expect(await service.refreshDue(now + 15 * DAY_MS)).toBe(2025);
      expect(await service.refreshDue(now + 15 * DAY_MS)).toBe(2024);
      for (let year = 2023; year >= 2013; year--) await service.refreshDue(now + 15 * DAY_MS);
      expect(await service.refreshDue(now + 15 * DAY_MS)).toBe(2026);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed year a day later and keeps what an earlier fetch saved', async () => {
    const entry = { id: 1, title: 'Piranesi', author: 'Susanna Clarke', text: 'Strange.' };
    const detail = vi.fn<NprClient['detail']>().mockImplementation((year) => Promise.resolve(year === 2026 ? [entry] : []));
    const { service } = make(detail);
    vi.useFakeTimers({ now });
    try {
      expect(await service.refreshDue(now)).toBe(2026);
      vi.setSystemTime(now + 8 * DAY_MS);
      for (let year = 2025; year >= 2013; year--) await service.refreshDue(now + 8 * DAY_MS);
      detail.mockRejectedValueOnce(new Error('NPR returned HTTP 503'));
      expect(await service.refreshDue(now + 8 * DAY_MS)).toBe(2026);
      expect(await service.refreshDue(now + 8 * DAY_MS + DAY_MS / 2)).toBeNull();
      expect(await service.forBook({ title: 'Piranesi', author: 'Susanna Clarke' })).toMatchObject([
        { review: { source: 'npr', title: 'NPR Books We Love 2026' } },
      ]);
      expect(await service.refreshDue(now + 9 * DAY_MS + 1)).toBe(2026);
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs failures with the duration, error class and error', async () => {
    const detail = vi.fn<NprClient['detail']>().mockRejectedValue(new TypeError('fetch failed'));
    const cache = new MemoryDiscoverCache();
    const service = new NprWriteupsService({ detail } as NprClient, cache as unknown as DiscoverStoreRepository, { nodeEnv: 'test' });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      expect(await service.refreshDue(now)).toBe(2026);
      vi.spyOn(cache, 'getMany').mockRejectedValue(new RangeError('cache down'));
      expect(await service.refreshDue(now)).toBeNull();
      expect(await service.forBook({ title: 'Piranesi', author: 'Susanna Clarke' })).toEqual([]);
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines).toEqual([
        expect.stringMatching(/^\[discover\.npr_writeups\] \[fail\] year=2026 durationMs=\d+ errorClass=TypeError error="fetch failed" - .+$/),
        expect.stringMatching(
          /^\[discover\.npr_writeups\] \[fail\] operation=read_marks durationMs=\d+ errorClass=RangeError error="cache down" - .+$/,
        ),
        expect.stringMatching(
          /^\[discover\.npr_writeups\] \[fail\] operation=read_writeups durationMs=\d+ errorClass=RangeError error="cache down" - .+$/,
        ),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('shows at most the two newest write-ups and nothing for an unknown book', async () => {
    const entry = { id: 1, title: 'Piranesi', author: 'Susanna Clarke', text: 'Strange.' };
    const { service } = make(vi.fn<NprClient['detail']>().mockResolvedValue([entry]));
    vi.useFakeTimers({ now });
    try {
      for (let year = 2026; year >= 2013; year--) await service.refreshDue(now);
      expect((await service.forBook({ title: 'Piranesi', author: 'Susanna Clarke' })).map(({ review }) => review.title)).toEqual([
        'NPR Books We Love 2026',
        'NPR Books We Love 2025',
      ]);
      expect(await service.forBook({ title: 'Unknown', author: 'Nobody' })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
