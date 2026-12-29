import type { DiscoverItem, DiscoverSection, DiscoverTodaysPick } from '@bookorbit/types';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { RequestUser } from '../../common/types/request-user';
import type { DiscoverCache } from './discover-cache';
import { discoverDay } from './discover-day';
import { DiscoverStoreRepository } from './discover-store.repository';
import type { BuiltItem, BuiltSection } from './pipeline/pick-scoring';
import type { DismissedWork } from './pipeline/dismissed-work';
import { isTasteRow, LATELY_ROW_ID, OUTSIDE_USUAL_ID } from './picking/taste-row-ids';

export function isPersonal({ kind }: Pick<DiscoverSection, 'kind'>): boolean {
  return kind !== 'list' && kind !== 'award';
}

/** A row outside the reader's tastes never gives the daily pick, nor does the next book of a series while picks are made by taste. */
function mayLead({ id, kind }: DiscoverSection, personal: readonly DiscoverSection[]): boolean {
  return id !== OUTSIDE_USUAL_ID && id !== LATELY_ROW_ID && (kind !== 'series' || !personal.some((section) => isTasteRow(section.id)));
}

export function requiresGoodreads(item: BuiltItem): boolean {
  return !!item.goodreads || (item.voteSources?.[0] === 'goodreads' && item.reason.kind !== 'list');
}

function savedRequiresGoodreads(item: DiscoverItem, sectionId: string, sections: BuiltSection[]): boolean {
  const current = sections.find(({ id }) => id === sectionId)?.items.find(({ workKey }) => workKey === item.workKey);
  if (current) return requiresGoodreads(current);
  return !!item.signals?.some(
    (signal) =>
      (signal.kind === 'list' && signal.link?.kind === 'list' && signal.link.list === 'goodreads_choice') ||
      (signal.kind === 'seeds' && signal.source === 'goodreads' && item.reason?.kind === 'seeds'),
  );
}

type SavedPick = DiscoverTodaysPick & { requiresGoodreads?: boolean };

@Injectable()
export class TodaysPickService {
  private readonly logger = new Logger(TodaysPickService.name);

  constructor(@Inject(DiscoverStoreRepository) private readonly cache: Pick<DiscoverCache, 'get' | 'set'>) {}

  async pick(
    user: RequestUser,
    sections: DiscoverSection[],
    now: Date,
    dismissed: (item: DismissedWork) => boolean,
    refresh: (item: DiscoverItem) => Promise<DiscoverItem | undefined>,
    goodreads?: { hidden: boolean; sections: BuiltSection[] },
  ): Promise<DiscoverTodaysPick | undefined> {
    const personal = sections.filter((section) => isPersonal(section) && section.kind !== 'coming_soon' && section.items.length);
    const first = personal.find(({ kind }) => kind === 'for_you') ?? personal.find((section) => mayLead(section, personal));
    if (!first) return undefined;

    const startedAt = Date.now();
    const day = discoverDay(now);
    const key = String(user.id);
    try {
      const saved = await this.cache.get<SavedPick>('todays-pick', 'reader', key);
      if (
        saved?.day === day &&
        !dismissed(saved.item) &&
        !(goodreads?.hidden && (saved.requiresGoodreads ?? savedRequiresGoodreads(saved.item, saved.sectionId, goodreads.sections)))
      ) {
        const current = personal.flatMap(({ items }) => items).find(({ workKey }) => workKey === saved.item.workKey);
        const item = current ?? (await refresh(saved.item));
        if (item) return { day, sectionId: saved.sectionId, item };
        // A narrower credential must not replace the reader's saved choice.
        return undefined;
      }

      const today = { day, item: first.items[0], sectionId: first.id };
      const provenance = goodreads && { requiresGoodreads: savedRequiresGoodreads(today.item, today.sectionId, goodreads.sections) };
      await this.cache.set('todays-pick', 'reader', key, { ...today, ...provenance });
      return today;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.todays_pick] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="Could not read or save the daily pick" - daily pick unavailable`,
      );
      return undefined;
    }
  }
}
