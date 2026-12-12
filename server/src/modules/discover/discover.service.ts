import { Inject, Injectable } from '@nestjs/common';
import type { DiscoverResponse, DiscoverSection } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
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
  constructor(
    @Inject(DiscoverStoreRepository) private readonly store: DiscoverApiStore,
    @Inject(ProviderConfigService) private readonly providerConfig: AudibleConfigReader,
    @Inject(DiscoverOwnershipService) private readonly ownership: Pick<DiscoverOwnershipService, 'annotate'>,
  ) {}

  async get(user: RequestUser): Promise<DiscoverResponse> {
    const now = new Date();
    const [state, { audible }] = await Promise.all([this.store.getState(user.id), this.providerConfig.getConfig()]);
    await this.store.markViewed(user.id, now, audible.enabled);

    const generatedAt = state?.generatedAt?.toISOString() ?? null;
    if (!audible.enabled) return { generatedAt, personal: 'source_off', sections: [] };

    const expired = !state?.generatedAt || now.getTime() - state.generatedAt.getTime() > DISCOVER_MAX_BUILD_AGE_MS;
    if (expired || state.state === 'source_off') {
      await this.store.markDue(user.id, now);
    }
    if (expired || (state.state === 'source_off' && !state.sections?.length)) {
      return { generatedAt, personal: 'building', sections: [] };
    }
    if (state.state === 'needs_seeds') return { generatedAt, personal: 'needs_seeds', sections: [] };

    return { generatedAt, personal: 'ready', sections: await this.visibleSections(state.sections ?? [], user) };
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

  private async visibleSections(sections: BuiltSection[], user: RequestUser): Promise<DiscoverSection[]> {
    if (sections.length === 0) return [];

    const dismissals = await this.store.dismissals(user.id);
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

    const visible = sections.map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          !authorlessKeys.has(item.workKey) &&
          !item.authors.some((author) => byAuthor.get(authorToken(author))?.some((work) => sameWork(work, item))),
      ),
    }));
    const unique = new Map<string, BuiltItem>(visible.flatMap(({ items }) => items.map((item) => [annotationKey(item), item])));
    if (unique.size === 0) return [];

    const annotated = new Map((await this.ownership.annotate([...unique.values()], user)).map((item) => [annotationKey(item), item]));
    return visible.flatMap((section) => {
      const items = section.items.flatMap((item) => {
        const state = annotated.get(annotationKey(item));
        return state ? [{ ...item, ebook: state.ebook, audiobook: state.audiobook }] : [];
      });
      return items.length ? [{ ...section, items }] : [];
    });
  }
}
