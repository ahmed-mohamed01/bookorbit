import type { DiscoverCriticSettings } from '@bookorbit/types';

import type { WebListsSettings } from '../web/web-lists.settings';
import type { CriticPagesService } from './critic-pages.service';
import type { CriticSite } from './critic-site';

interface SearchSettings {
  settings(): Promise<Pick<WebListsSettings, 'searchUrl'>>;
}

/** The critic sites' switches, since when one fails, and whether the search server they need is set. */
export async function criticSettings(
  pages: Pick<CriticPagesService, 'switches' | 'failingSince'>,
  webLists: SearchSettings,
): Promise<DiscoverCriticSettings> {
  const [switches, failingSince, { searchUrl }] = await Promise.all([pages.switches(), pages.failingSince(), webLists.settings()]);
  return { ...switches, failingSince, searchReady: !!searchUrl };
}

export async function saveCriticSite(
  pages: Pick<CriticPagesService, 'switches' | 'failingSince' | 'setSwitch'>,
  webLists: SearchSettings,
  { site, enabled }: { site: CriticSite; enabled: boolean },
): Promise<DiscoverCriticSettings> {
  await pages.setSwitch(site, enabled);
  return criticSettings(pages, webLists);
}
