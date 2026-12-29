import { Injectable } from '@nestjs/common';

import { readBoundedText } from '../../../common/utils/bounded-response';
import { safeFetch } from '../../../common/utils/safe-fetch';
import { ensureSafeSelfHostedUrl, selfHostedSafeRemoteHostOptions } from '../../../common/utils/self-hosted-service-url.utils';
import { WEB_FAILED_ENGINE_SHARE, WEB_SEARCH_MAX_BYTES, WEB_SEARCH_TIMEOUT_MS, WEB_USER_AGENT } from './web-lists.config';

export interface WebResult {
  url: string;
  title: string;
  snippet?: string;
}

export interface WebSearchAnswer {
  results: WebResult[];
  /** Engines that did not answer, so a run can back off when the search is mostly failing. */
  failedEngines: number;
  engines: number;
}

export class WebSearchError extends Error {
  override name = 'WebSearchError';
}

const MAX_RESULTS = 30;

@Injectable()
export class SearxngSearchClient {
  /** The admin set this URL, so it alone may be on the LAN. */
  async search(baseUrl: string, query: string): Promise<WebSearchAnswer> {
    const url = new URL(`${baseUrl.replace(/\/+$/, '')}/search`);
    url.search = new URLSearchParams({ q: query, format: 'json', language: 'en', safesearch: '1' }).toString();
    await ensureSafeSelfHostedUrl(url.href);
    const response = await safeFetch(
      url.href,
      {
        headers: { 'User-Agent': WEB_USER_AGENT, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(WEB_SEARCH_TIMEOUT_MS),
      },
      { ...selfHostedSafeRemoteHostOptions(), pinResolvedAddress: true },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      // 403 here is SearXNG with JSON output turned off.
      throw new WebSearchError(`search answered ${response.status}`);
    }
    return readSearxng(JSON.parse(await readBoundedText(response, WEB_SEARCH_MAX_BYTES)) as unknown);
  }
}

export function readSearxng(body: unknown): WebSearchAnswer {
  const value = (body ?? {}) as { results?: unknown; unresponsive_engines?: unknown };
  if (!Array.isArray(value.results)) throw new WebSearchError('search answered without a list of results');
  const engines = new Set<string>();
  const seen = new Set<string>();
  const read: WebResult[] = [];
  for (const raw of value.results as unknown[]) {
    const entry = (raw ?? {}) as { url?: unknown; title?: unknown; content?: unknown; engines?: unknown };
    if (Array.isArray(entry.engines)) for (const engine of entry.engines) if (typeof engine === 'string') engines.add(engine);
    if (typeof entry.url !== 'string' || entry.url.length > 2048) continue;
    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    url.hash = '';
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const snippet = typeof entry.content === 'string' ? entry.content.slice(0, 500).trim() : '';
    read.push({ url: url.href, title: typeof entry.title === 'string' ? entry.title.slice(0, 300) : '', ...(snippet ? { snippet } : {}) });
    if (read.length >= MAX_RESULTS) break;
  }
  const failed = Array.isArray(value.unresponsive_engines) ? value.unresponsive_engines.length : 0;
  return { results: read, failedEngines: failed, engines: engines.size + failed };
}

/** Mostly failing engines, or no answer at all with some failing, is an outage rather than a query with no hits. */
export function searchFailing(answer: WebSearchAnswer): boolean {
  if (!answer.failedEngines) return false;
  return !answer.results.length || answer.failedEngines / answer.engines > WEB_FAILED_ENGINE_SHARE;
}
