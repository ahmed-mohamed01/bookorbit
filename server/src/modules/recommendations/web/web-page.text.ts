import { load } from 'cheerio';

import { isColliderUrl } from './collider';
import { WEB_TEXT_MAX_CHARS } from './web-lists.config';

export interface PageText {
  title: string;
  /** The site's own name for itself, or its host without "www.". */
  siteName: string;
  /** When the page says it was published or last updated, as an ISO time. */
  publishedAt: string | null;
  text: string;
  headings: string[];
  /** True when the text was cut at WEB_TEXT_MAX_CHARS. */
  truncated: boolean;
}

const DROPPED = 'script,style,noscript,template,svg,iframe,nav,footer,aside,form,header nav,[aria-hidden="true"],[hidden]';
const BLOCKS = 'address,article,blockquote,div,dl,dt,dd,figcaption,figure,h1,h2,h3,h4,h5,h6,hr,li,main,ol,p,pre,section,table,tr,ul';
const MAX_NAME = 80;
const MAX_TAGS = 50_000;
const MAX_DEPTH = 400;
const MAX_ATTRIBUTES = 50_000;
const MAX_TAG_ATTRIBUTES = 400;
const VOID = new Set('area base br col embed hr image img input keygen link meta param source track wbr'.split(' '));
const OPTIONAL_END = new Set('p li dt dd tr td th tbody thead tfoot option'.split(' '));
const TABLE_SECTIONS = ['td', 'th', 'tr', 'tbody', 'thead', 'tfoot'];
const IMPLIED_END = new Map([
  ['dt', ['dt', 'dd']],
  ['dd', ['dt', 'dd']],
  ['td', ['td', 'th']],
  ['th', ['td', 'th']],
  ['tr', ['td', 'th', 'tr']],
  ['tbody', TABLE_SECTIONS],
  ['thead', TABLE_SECTIONS],
  ['tfoot', TABLE_SECTIONS],
]);
const RAW_TEXT = new Set('script style title textarea iframe noembed noframes noscript xmp'.split(' '));
const HTML_INTEGRATION = new Set('foreignobject desc title mi mo mn ms mtext annotation-xml'.split(' '));
const FOREIGN_BREAKOUT = new Set(
  'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var'.split(
    ' ',
  ),
);
const SPACE = /[\t\n\f\r ]*/y;
const TAG = /<(\/?)([a-z][^\t\n\f\r />]*)/iy;
const ATTRIBUTE = /[^\t\n\f\r />][^\t\n\f\r /=>]*/y;
const UNQUOTED = /[^\t\n\f\r >]*/y;
const COMMENT_END = /--!?>/g;

export class PageComplexityError extends Error {
  override readonly name = 'PageComplexityError';
}

/** Throws before a parser spends too long on a page: too deep, or too many tags or attributes. */
export function guardHtml(html: string): void {
  const open: { name: string; foreign: boolean }[] = [];
  let nodes = 0;
  let attributes = 0;
  let cursor = 0;
  while ((cursor = html.indexOf('<', cursor)) !== -1) {
    if (html.startsWith('<!--', cursor)) {
      if (++nodes > MAX_TAGS) throw new PageComplexityError();
      cursor += 4;
      if (html[cursor] === '>' || html.startsWith('->', cursor)) {
        cursor = html.indexOf('>', cursor) + 1;
      } else {
        COMMENT_END.lastIndex = cursor;
        if (!COMMENT_END.test(html)) return;
        cursor = COMMENT_END.lastIndex;
      }
      continue;
    }
    TAG.lastIndex = cursor;
    const tag = TAG.exec(html);
    if (!tag) {
      const next = html[cursor + 1];
      if (next === '!' || next === '?' || (next === '/' && html[cursor + 2] !== '>')) {
        if (++nodes > MAX_TAGS) throw new PageComplexityError();
        if (html.startsWith('<![CDATA[', cursor) && open.some((tag) => tag.foreign)) throw new PageComplexityError();
        cursor = html.indexOf('>', cursor + 2);
        if (cursor === -1) return;
      }
      cursor++;
      continue;
    }
    const closing = tag[1] === '/';
    const name = tag[2].toLowerCase();
    if (name.includes('<')) throw new PageComplexityError();
    if (!closing && ++nodes > MAX_TAGS) throw new PageComplexityError();
    cursor = TAG.lastIndex;
    let tagAttributes = 0;
    let fontBreakout = false;
    while (cursor < html.length) {
      SPACE.lastIndex = cursor;
      SPACE.test(html);
      cursor = SPACE.lastIndex;
      if (html[cursor] === '>' || html.startsWith('/>', cursor)) break;
      ATTRIBUTE.lastIndex = cursor;
      if (!ATTRIBUTE.test(html)) {
        cursor++;
        continue;
      }
      if (++attributes > MAX_ATTRIBUTES || ++tagAttributes > MAX_TAG_ATTRIBUTES) throw new PageComplexityError();
      if (name === 'font' && /^(?:color|face|size)$/i.test(html.slice(cursor, ATTRIBUTE.lastIndex))) fontBreakout = true;
      SPACE.lastIndex = ATTRIBUTE.lastIndex;
      SPACE.test(html);
      cursor = SPACE.lastIndex;
      if (html[cursor] !== '=') continue;
      SPACE.lastIndex = cursor + 1;
      SPACE.test(html);
      cursor = SPACE.lastIndex;
      const quote = html[cursor];
      if (quote === '"' || quote === "'") {
        cursor = html.indexOf(quote, cursor + 1);
        if (cursor === -1) return;
        cursor++;
      } else {
        UNQUOTED.lastIndex = cursor;
        UNQUOTED.test(html);
        cursor = UNQUOTED.lastIndex;
      }
    }
    if (cursor >= html.length) return;
    const selfClosing = html[cursor] === '/';
    cursor += selfClosing ? 2 : 1;

    if (closing ? name === 'p' || name === 'br' : fontBreakout || FOREIGN_BREAKOUT.has(name)) {
      for (let top = open.length - 1; open[top]?.foreign && !HTML_INTEGRATION.has(open[top].name); top--) {
        open[top].foreign = false;
      }
    }
    if (closing) {
      // A stray close must not cancel the depth of an unrelated opening tag.
      let top = open.length - 1;
      while (top >= 0 && open[top].name !== name && OPTIONAL_END.has(open[top].name)) top--;
      if (open[top]?.name === name) open.length = top;
      // The parser can turn stray closing tags for these elements into new nodes.
      else if ((name === 'p' || name === 'br') && ++nodes > MAX_TAGS) throw new PageComplexityError();
      continue;
    }
    const parent = open.at(-1);
    const inForeign = open.some((tag) => tag.foreign);
    // A slash can close a foreign element. HTML elements inside an SVG integration point still ignore it.
    const foreign = name === 'svg' || name === 'math' || (!!parent?.foreign && !HTML_INTEGRATION.has(parent.name));
    if (foreign ? selfClosing : VOID.has(name) && (!inForeign || FOREIGN_BREAKOUT.has(name))) continue;
    if (!foreign && !inForeign && OPTIONAL_END.has(name)) {
      const implied = IMPLIED_END.get(name) ?? [name];
      while (open.length && implied.includes(open[open.length - 1].name)) open.pop();
    }
    open.push({ name, foreign });
    if (open.length > MAX_DEPTH) throw new PageComplexityError();
    if (RAW_TEXT.has(name) && !foreign) {
      // In these contexts a raw-text start may be ignored. Skipping to its end could miss real tags.
      if (inForeign || open.some((tag) => tag.name === 'select' || tag.name === 'frameset')) throw new PageComplexityError();
      const endTag = `</${name}(?=[\\t\\n\\f\\r />])`;
      const end = new RegExp(name === 'script' ? `<!--|${endTag}` : endTag, 'ig');
      end.lastIndex = cursor;
      let match = end.exec(html);
      while (match?.[0] === '<!--') {
        // Only an escaped script can enter the double-escaped state, where the first end tag is text.
        const escaped = new RegExp(`-->|<script(?=[\\t\\n\\f\\r />])|${endTag}`, 'ig');
        escaped.lastIndex = match.index + 2;
        match = escaped.exec(html);
        if (match?.[0].toLowerCase().startsWith('<script')) throw new PageComplexityError();
        if (match?.[0] !== '-->') break;
        end.lastIndex = escaped.lastIndex;
        match = end.exec(html);
      }
      if (!match) throw new PageComplexityError();
      cursor = match.index;
    }
  }
}

/** Plain text for the model, with the few facts a card needs. Nothing here is trusted: it is only ever data. */
export function pageText(html: string, url: string): PageText {
  guardHtml(html);
  const $ = load(html);
  const meta = (selector: string) => $(selector).first().attr('content')?.trim() ?? '';
  const host = new URL(url).hostname.replace(/^www\./, '');
  const siteName = oneLine(meta('meta[property="og:site_name"]')).slice(0, MAX_NAME) || host;
  const title = oneLine(meta('meta[property="og:title"]') || $('title').first().text() || $('h1').first().text()).slice(0, 300);
  const publishedAt = dateOf(
    // Collider's lists are ordered by when they came out, and it often touches up old ones.
    (isColliderUrl(url) && meta('meta[property="article:published_time"]')) ||
      meta('meta[property="article:modified_time"]') ||
      meta('meta[property="article:published_time"]') ||
      $('time[datetime]').first().attr('datetime') ||
      jsonLdDate(
        $('script[type="application/ld+json"]')
          .map((_, element) => $(element).text())
          .get(),
      ),
  );

  $(DROPPED).remove();
  $('br').replaceWith('\n');
  $('span').each((_, element) => {
    const span = $(element);
    if (!span.children().length && /^#?\d+[.)]?$/.test(span.text().trim())) span.before('\n').after('\n');
  });
  $(BLOCKS).each((_, element) => {
    $(element).append('\n');
  });
  const root = $('article').length === 1 ? $('article') : $('main').length === 1 ? $('main') : $('body');
  const full = root
    .text()
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return {
    title,
    siteName,
    publishedAt,
    text: full.slice(0, WEB_TEXT_MAX_CHARS),
    headings: root
      .find('h2,h3,h4,h5,h6')
      .map((_, heading) => oneLine($(heading).text()))
      .get(),
    truncated: full.length > WEB_TEXT_MAX_CHARS,
  };
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function jsonLdDate(blocks: string[]): string {
  for (const block of blocks) {
    const found = /"date(?:Modified|Published)"\s*:\s*"([^"]{8,40})"/.exec(block);
    if (found) return found[1];
  }
  return '';
}

/** Dates from the future or before the web are a page's mistake, not a date. */
function dateOf(value: string | undefined): string | null {
  if (!value) return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at > Date.now() + 2 * 24 * 60 * 60 * 1000 || at < Date.UTC(1995, 0, 1)) return null;
  return new Date(at).toISOString();
}
