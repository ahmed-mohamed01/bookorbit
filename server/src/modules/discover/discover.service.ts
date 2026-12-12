import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DiscoverPersonalState, DiscoverResponse, DiscoverSection } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { AwardStoreRepository } from './awards/award-store.repository';
import { AWARDS } from './awards/award.config';
import { DiscoverOwnershipService } from './discover-ownership.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DISCOVER_MAX_BUILD_AGE_MS } from './discover.constants';
import type { BuiltItem, BuiltSection } from './pipeline/pick-scoring';
import { authorToken, sameWork, workKey, type WorkRef } from './pipeline/work-identity';

type DiscoverApiStore = Pick<DiscoverStoreRepository, 'getState' | 'markViewed' | 'markDue' | 'dismissals' | 'addDismissal' | 'removeDismissal'>;
type AudibleConfigReader = { getConfig(): Promise<{ audible: { enabled: boolean } }> };

function annotationKey(item: BuiltItem): string {
  return `${item.workKey}:${item.audibleId ?? ''}`;
}

@Injectable()
export class DiscoverService {
  private readonly logger = new Logger(DiscoverService.name);

  constructor(
    @Inject(DiscoverStoreRepository) private readonly store: DiscoverApiStore,
    @Inject(ProviderConfigService) private readonly providerConfig: AudibleConfigReader,
    @Inject(DiscoverOwnershipService) private readonly ownership: Pick<DiscoverOwnershipService, 'annotate'>,
    @Inject(AwardStoreRepository) private readonly awards: Pick<AwardStoreRepository, 'current'>,
  ) {}

  async get(user: RequestUser): Promise<DiscoverResponse> {
    const now = new Date();
    const [state, { audible }, awards] = await Promise.all([this.store.getState(user.id), this.providerConfig.getConfig(), this.awardSections(now)]);
    await this.store.markViewed(user.id, now, audible.enabled);

    const generatedAt = state?.generatedAt?.toISOString() ?? null;
    const respond = async (personal: DiscoverPersonalState, sections: BuiltSection[] = []): Promise<DiscoverResponse> => ({
      generatedAt,
      personal,
      sections: await this.annotated([...sections, ...awards], user),
    });
    if (!audible.enabled) return respond('source_off');

    const expired = !state?.generatedAt || now.getTime() - state.generatedAt.getTime() > DISCOVER_MAX_BUILD_AGE_MS;
    if (expired || state.state === 'source_off') {
      await this.store.markDue(user.id, now);
    }
    if (expired || (state.state === 'source_off' && !state.sections?.length)) return respond('building');
    if (state.state === 'needs_seeds') return respond('needs_seeds');

    return respond('ready', await this.withoutDismissed(state.sections ?? [], user.id));
  }

  async dismiss(user: RequestUser, work: WorkRef): Promise<{ workKey: string }> {
    const key = workKey(work);
    await this.store.addDismissal(user.id, { ...work, workKey: key });
    return { workKey: key };
  }

  async undoDismissal(user: RequestUser, key: string): Promise<void> {
    await this.store.removeDismissal(user.id, key);
    await this.store.markDue(user.id, new Date());
  }

  private async awardSections(now: Date): Promise<BuiltSection[]> {
    const startedAt = Date.now();
    try {
      const rows = new Map((await this.awards.current(new Date(now.getTime() - DISCOVER_MAX_BUILD_AGE_MS))).map((row) => [row.awardId, row]));
      return AWARDS.flatMap((award) => {
        const row = rows.get(award.id);
        return row ? [{ award, row }] : [];
      })
        .sort((a, b) => b.row.year - a.row.year || b.award.month - a.award.month)
        .map(({ award, row }) => ({
          id: `award:${award.id}`,
          kind: 'award',
          title: `${award.title} ${row.year}`,
          ...(award.category ? { subtitle: award.category } : {}),
          items: row.items.map(({ item }) => item),
        }));
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.award_rows] [fail] durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="Could not read award rows" - returning personal rows only`,
      );
      return [];
    }
  }

  private async withoutDismissed(sections: BuiltSection[], userId: number): Promise<BuiltSection[]> {
    if (sections.length === 0) return [];

    const dismissals = await this.store.dismissals(userId);
    const authorlessKeys = new Set<string>();
    const byAuthor = new Map<string, WorkRef[]>();
    for (const work of dismissals) {
      const authors = new Set(work.authors.map(authorToken).filter(Boolean));
      if (authors.size === 0) authorlessKeys.add(work.workKey);
      for (const author of authors) {
        const matches = byAuthor.get(author);
        if (matches) matches.push(work);
        else byAuthor.set(author, [work]);
      }
    }

    return sections.map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          !authorlessKeys.has(item.workKey) &&
          !item.authors.some((author) => byAuthor.get(authorToken(author))?.some((work) => sameWork(work, item))),
      ),
    }));
  }

  private async annotated(sections: BuiltSection[], user: RequestUser): Promise<DiscoverSection[]> {
    const unique = new Map<string, BuiltItem>(sections.flatMap(({ items }) => items.map((item) => [annotationKey(item), item])));
    if (unique.size === 0) return [];

    const annotated = new Map((await this.ownership.annotate([...unique.values()], user)).map((item) => [annotationKey(item), item]));
    return sections.flatMap((section) => {
      const items = section.items.flatMap((item) => {
        const state = annotated.get(annotationKey(item));
        return state ? [{ ...item, ebook: state.ebook, audiobook: state.audiobook }] : [];
      });
      return items.length ? [{ ...section, items }] : [];
    });
  }
}
