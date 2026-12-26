type MarkupNode = { type: string; name?: string; data?: string; attribs?: Record<string, string>; children?: MarkupNode[] };

interface Piece {
  text: string;
  bold: boolean;
  italic: boolean;
  href: string | null;
  lineBreak: boolean;
}

export interface GuardianHeading {
  /** The bold text a paragraph opens with, joined across its tags. */
  bold: string;
  /** The part of it inside a link. */
  linked: string;
  hrefs: string[];
  /** The line below it, when all of it is italic. */
  credit: string;
}

function pieces(node: MarkupNode, style: Omit<Piece, 'text' | 'lineBreak'>): Piece[] {
  if (node.type === 'text') return [{ ...style, text: node.data ?? '', lineBreak: false }];
  if (node.name === 'br') return [{ ...style, text: ' ', lineBreak: true }];
  const inner = {
    bold: style.bold || node.name === 'strong' || node.name === 'b',
    italic: style.italic || node.name === 'em' || node.name === 'i',
    href: node.name === 'a' ? (node.attribs?.href ?? '') : style.href,
  };
  return (node.children ?? []).flatMap((child) => pieces(child, inner));
}

/**
 * A book's heading is one line of bold text, but the editor leaves it in any number of tags: split
 * inside a word, around a space or a bracket, with the line break inside or outside the last one.
 */
export function readGuardianHeading(paragraph: MarkupNode): GuardianHeading {
  const all = pieces(paragraph, { bold: false, italic: false, href: null });
  const start = all.findIndex(({ text }) => text.trim());
  const line = start === -1 ? [] : all.slice(start);
  const boldEnd = line.findIndex(({ text, bold, lineBreak }) => lineBreak || (!bold && text.trim()));
  const heading = boldEnd === -1 ? line : line.slice(0, boldEnd);
  const below = boldEnd !== -1 && line[boldEnd].lineBreak ? line.slice(boldEnd + 1) : [];
  const creditEnd = below.findIndex(({ lineBreak }) => lineBreak);
  const credit = creditEnd === -1 ? below : below.slice(0, creditEnd);
  const links = heading.filter(({ href }) => href !== null);

  return {
    bold: heading.map(({ text }) => text).join(''),
    linked: links.map(({ text }) => text).join(''),
    hrefs: [...new Set(links.map(({ href }) => href ?? ''))],
    credit: credit.every(({ text, italic }) => italic || !text.trim()) ? credit.map(({ text }) => text).join('') : '',
  };
}
