import type { DiscoverCache } from '../discover-cache';
import { GOODREADS_CACHE_VERSION } from '../discover.constants';
import { choiceUrl, shelfUrl } from '../lists/goodreads-pages.parser';
import {
  CHOICE_CATEGORIES,
  GOODREADS_CHOICE_FIRST_YEAR,
  GOODREADS_ORIGIN,
  GOODREADS_SHELVES,
  GUARDIAN_API_ORIGIN,
  GUARDIAN_SITE_ORIGIN,
  HARDCOVER_SITE_ORIGIN,
  NPR_FIRST_YEAR,
  NPR_ORIGIN,
} from '../lists/list.config';
import type { ListStoreRepository } from '../lists/list-store.repository';
import { isColliderUrl } from './collider';
import { WEB_EXCLUDED_HOSTS } from './web-lists.config';

const GOODREADS_HOST = new URL(GOODREADS_ORIGIN).hostname;
const GOODREADS_SHELF_PATHS = new Set(GOODREADS_SHELVES.map((shelf) => new URL(shelfUrl(shelf)).pathname));

function onHost(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isGoodreadsHost(host: string): boolean {
  return onHost(host.replace(/\.$/, ''), 'goodreads.com');
}

function siteHost(host: string): string {
  return host.replace(/\.$/, '').replace(/^(?:www\.|m\.)/, '');
}

function isChoice(path: string): boolean {
  const year = Number(/-(\d{4})$/.exec(path)?.[1]);
  return year >= GOODREADS_CHOICE_FIRST_YEAR && CHOICE_CATEGORIES.some((category) => new URL(choiceUrl(category, year)).pathname === path);
}

function fixedCoverage(host: string, path: string): string | undefined {
  if (host === 'goodreads.com') {
    if (GOODREADS_SHELF_PATHS.has(path) || isChoice(path)) return 'Goodreads Choice and shelves reader';
    if (/^\/(?:list\/book|book\/similar)\/\d{1,12}$/.test(path)) return 'Goodreads book lists and similar books reader';
  }
  if (host === new URL(NPR_ORIGIN).hostname) {
    const year = Number(/^\/best-books\/(\d{4})(?:-detail)?\.json$/.exec(path)?.[1]);
    if (path === '/best-books' || year >= NPR_FIRST_YEAR) return 'NPR Books We Love reader';
  }
  if (host === new URL(GUARDIAN_API_ORIGIN).hostname && path === '/search') return 'Guardian reader';
  if ((host === new URL(HARDCOVER_SITE_ORIGIN).hostname && path === '/trending/month') || (host === 'api.hardcover.app' && path === '/v1/graphql'))
    return 'Hardcover trending reader';
}

function goodreadsListKey(host: string, path: string): string | undefined {
  if (host !== 'goodreads.com') return;
  const id = /^\/list\/show\/(\d{1,12})(?:\.[A-Za-z0-9_%.-]+)?$/.exec(path)?.[1];
  return id ? `${id}@${GOODREADS_CACHE_VERSION}` : undefined;
}

function guardianListId(host: string, path: string): string | undefined {
  if (host === siteHost(new URL(GUARDIAN_SITE_ORIGIN).hostname) && /^\/books\/[\w-]+(?:\/[\w-]+)*$/.test(path)) {
    return `guardian:${path.slice(1)}`;
  }
}

export async function coveredSourceUrls(
  urls: Iterable<string>,
  cache: Pick<DiscoverCache, 'getMany'>,
  lists: Pick<ListStoreRepository, 'coveredGuardianLists'>,
): Promise<Map<string, string>> {
  const covered = new Map<string, string>();
  const goodreads = new Map<string, string>();
  const guardian = new Map<string, string>();
  for (const url of urls) {
    const target = new URL(url);
    const host = siteHost(target.hostname);
    const path = target.pathname.replace(/\/+$/, '');
    if (target.protocol !== 'https:' && target.protocol !== 'http:') continue;
    const excluded = Object.entries(WEB_EXCLUDED_HOSTS).find(([domain]) => onHost(host, domain));
    const fixed = excluded?.[1] ?? (target.port ? undefined : isColliderUrl(url) ? 'Collider reader' : fixedCoverage(host, path));
    if (fixed) {
      covered.set(url, fixed);
      continue;
    }
    if (target.port) continue;
    const key = goodreadsListKey(host, path);
    if (key) goodreads.set(url, key);
    const id = guardianListId(host, path);
    if (id) guardian.set(url, id);
  }
  const [savedGoodreads, savedGuardian] = await Promise.all([
    goodreads.size ? cache.getMany('goodreads-list', GOODREADS_HOST, [...new Set(goodreads.values())]) : new Map(),
    guardian.size ? lists.coveredGuardianLists([...new Set(guardian.values())]) : new Set(),
  ]);
  for (const [url, key] of goodreads) if (savedGoodreads.has(key)) covered.set(url, 'Goodreads reader lists');
  for (const [url, id] of guardian) if (savedGuardian.has(id)) covered.set(url, 'Guardian reader');
  return covered;
}
