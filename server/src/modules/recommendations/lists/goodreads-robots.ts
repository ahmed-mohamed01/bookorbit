import { readBoundedText } from '../../../common/utils/bounded-response';
import { DiscoverSourceError } from '../providers/discover-source';
import type { GoodreadsBudget } from './goodreads-budget';
import { GOODREADS_ORIGIN, LIST_DAY_MS, LIST_TIMEOUT_MS, LIST_USER_AGENT } from './list.config';

interface Rule {
  allow: boolean;
  path: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
  delay: number;
}

function matchingGroups(text: string, useCrawlDelay: boolean): Group[] {
  const groups: Group[] = [];
  let group: Group = { agents: [], rules: [], delay: 0 };
  let directives = false;
  for (const line of text.split('\n')) {
    const [, key, value] = /^\s*([\w-]+):\s*([^#]*?)\s*(?:#.*)?$/.exec(line) ?? [];
    if (!key) continue;
    switch (key.toLowerCase()) {
      case 'user-agent':
        if (directives) {
          groups.push(group);
          group = { agents: [], rules: [], delay: 0 };
          directives = false;
        }
        group.agents.push(value.toLowerCase());
        break;
      case 'crawl-delay':
        if (useCrawlDelay) {
          directives = true;
          if (/^\d+(?:\.\d+)?$/.test(value)) group.delay = Math.max(group.delay, Number(value) * 1000);
        }
        break;
      case 'allow':
      case 'disallow':
        directives = true;
        if (value && group.agents.length) group.rules.push({ allow: key.toLowerCase() === 'allow', path: value });
        break;
    }
  }
  groups.push(group);
  const exact = groups.filter(({ agents }) => agents.includes(LIST_USER_AGENT.toLowerCase()));
  return exact.length ? exact : groups.filter(({ agents }) => agents.includes('*'));
}

export function robotsAllows(text: string, path: string): boolean {
  return groupsAllow(matchingGroups(text, false), path);
}

export function robotsCrawlDelay(text: string): number {
  return crawlDelay(matchingGroups(text, true));
}

function crawlDelay(groups: Group[]): number {
  return Math.min(600_000, Math.max(0, ...groups.map(({ delay }) => delay)));
}

function groupsAllow(groups: Group[], path: string): boolean {
  const rules = groups.flatMap(({ rules }) => rules);
  return (
    rules.filter((rule) => matchesPath(rule.path, path)).sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0]
      ?.allow ?? true
  );
}

function matchesPath(rule: string, path: string): boolean {
  const anchored = rule.endsWith('$');
  const parts = (anchored ? rule.slice(0, -1) : rule).split('*');
  const [start, ...tail] = parts;
  if (!path.startsWith(start)) return false;
  if (anchored && tail.length === 0) return path === start;
  const end = anchored ? tail.pop()! : '';
  if (!path.endsWith(end)) return false;
  let from = start.length;
  for (const part of tail) {
    const next = path.indexOf(part, from);
    if (next < 0) return false;
    from = next + part.length;
  }
  return from <= path.length - end.length;
}

export class GoodreadsRobots {
  private cached?: { rules: string; until: number; reviewGroups?: Group[] };
  private pending?: Promise<string>;

  constructor(private readonly runner: Pick<GoodreadsBudget, 'run' | 'stop'> | (() => Promise<string>)) {}

  get crawlDelayMs(): number {
    return crawlDelay(this.cached?.reviewGroups ?? []);
  }

  async allows(url: string): Promise<boolean> {
    const { origin, pathname, search } = new URL(url);
    if (origin !== GOODREADS_ORIGIN) return false;
    const rules =
      this.cached && this.cached.until > Date.now()
        ? this.cached.rules
        : await (this.pending ??= this.read().finally(() => {
            this.pending = undefined;
          }));
    const reviewGroups = this.cached?.reviewGroups;
    return reviewGroups ? groupsAllow(reviewGroups, pathname + search) : robotsAllows(rules, pathname + search);
  }

  private async read(): Promise<string> {
    const runner = this.runner;
    return typeof runner === 'function' ? this.remember(await runner(), true) : this.readBudgeted(runner);
  }

  private remember(rules: string, reviewFill = false): string {
    this.cached = { rules, until: Date.now() + LIST_DAY_MS, reviewGroups: reviewFill ? matchingGroups(rules, true) : undefined };
    return rules;
  }

  private readBudgeted(budget: Pick<GoodreadsBudget, 'run' | 'stop'>): Promise<string> {
    return budget.run(async () => {
      const response = await fetch(new URL('/robots.txt', GOODREADS_ORIGIN), {
        headers: { 'User-Agent': LIST_USER_AGENT },
        redirect: 'error',
        signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      });
      if ([403, 429, 503].includes(response.status)) budget.stop();
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status !== 404) throw new DiscoverSourceError('Goodreads robots.txt is unavailable', 'source');
      }
      return this.remember(response.ok ? await readBoundedText(response, 64 * 1024) : '');
    });
  }
}
