import type { DiscoverLane, DiscoverLatestCard } from '@bookorbit/types';

import type { BrowseHeaderDraft } from '../browse/browse-header';
import type { StoredList } from '../lists/list-store.repository';
import { laneFit } from '../pipeline/genre-lane';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { workKey } from '../pipeline/work-identity';
import type { LatestDraft } from './latest-cards';

const ID = 'web:consensus';
const TITLE = 'From around the web';
const LINK_LIMIT = 10;

type Link = NonNullable<DiscoverLatestCard['links']>[number];
type Site = { host: string; link?: Link };
type Recommendation = { item: BuiltItem; sites: Map<string, Site>; fit: number };

function siteFor(list: StoredList): Site | undefined {
  const url = URL.parse(list.url);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return;
  const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  const separator = list.title.indexOf(': ');
  const name = (separator > 0 ? list.title.slice(0, separator).trim() : '') || host;
  return { host, ...(url.protocol === 'https:' ? { link: { name, url: url.href } } : {}) };
}

export function webConsensus(
  rows: BrowseHeaderDraft[],
  lists: ReadonlyMap<string, StoredList>,
  weights: Partial<Record<DiscoverLane, number>> = {},
): { draft: LatestDraft; row: BrowseHeaderDraft } | undefined {
  const lanes = laneFit(Object.entries(weights).map(([lane, weight]) => ({ lane: lane as DiscoverLane, weight })));
  const works = new Map<string, Recommendation>();
  for (const row of rows) {
    const list = lists.get(row.id);
    if (list?.source !== 'web') continue;
    const site = siteFor(list);
    if (!site) continue;
    const fit = lanes.part(list.lane);
    for (const item of row.items) {
      const key = workKey(item);
      const recommendation = works.get(key) ?? { item, sites: new Map<string, Site>(), fit };
      if (!recommendation.item.audibleId && item.audibleId) recommendation.item = item;
      recommendation.fit = Math.max(recommendation.fit, fit);
      if (!recommendation.sites.get(site.host)?.link) recommendation.sites.set(site.host, site);
      works.set(key, recommendation);
    }
  }

  const shared = [...works.values()]
    .filter(({ sites }) => sites.size >= 2)
    .sort((a, b) => b.sites.size - a.sites.size || b.fit - a.fit || a.item.title.localeCompare(b.item.title));
  if (!shared.length) return;

  const byHost = new Map<string, Link>();
  for (const { sites } of shared) {
    for (const { host, link } of sites.values()) if (link && !byHost.has(host)) byHost.set(host, link);
  }
  const links = [...byHost.values()].slice(0, LINK_LIMIT);
  const items = shared.map(({ item, sites }) => ({
    ...item,
    reason: { kind: 'list', listTitle: TITLE, otherListCount: sites.size - 1 } as const,
    webSiteCount: sites.size,
  }));
  return {
    draft: {
      id: ID,
      kind: 'web_consensus',
      source: 'web',
      sourceName: TITLE,
      title: TITLE,
      publishedAt: null,
      year: null,
      lane: null,
      ...(links.length >= 2 ? { links } : {}),
    },
    row: { id: ID, source: 'web', kind: 'list', title: TITLE, year: null, items },
  };
}
