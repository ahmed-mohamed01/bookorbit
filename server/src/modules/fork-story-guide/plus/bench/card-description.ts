import type {
  ForkStoryGuideCard,
  ForkStoryGuideEvent,
  ForkStoryGuideStrand,
  ForkStoryGuideTie,
  StoryGuideAnchor,
  StoryGuideChronicle,
} from '@bookorbit/types';
import { compareAnchors } from '../../../story-guides/fixes/apply-fixes';
import { escapeRegExp, WORD_CHAR } from '../../../story-guides/pipeline/name-text';
import { EVENT_VIEW_LIMIT, hasPortrait, LATELY_STALE_UNITS, PERSON_KEY_EVENTS_PER_END, VISIBLE_MAJOR_EVENTS_LIMIT } from '../card/card-fields';
import { timeLabel } from '../strands';
import { earlierFactGroups, personOpening, worldOpening } from '../card/card-state';
import type { PlusStoryGuidePayload } from '../passage-count';

type Entity = PlusStoryGuidePayload['entities'][number];

const nameText = (text: string) => text.trim().replace(/’/gu, "'").replace(/\s+/gu, ' ');

export function matchingCardEvents(events: readonly ForkStoryGuideEvent[], entity: Entity, visible: (at: StoryGuideAnchor) => boolean) {
  const revealed = events.filter(({ through }) => visible(through));
  const replaced = new Set(revealed.map(({ replaces }) => replaces));
  const joins = entity.joins.filter(({ at, key }) => key !== entity.key && visible(at));
  return revealed.filter(({ id, who, where, text, through }) => {
    if (replaced.has(id)) return false;
    if (entity.guise?.type === 'persona' && visible(entity.guise.from) && who.includes(entity.key)) return true;
    const participants = entity.kind === 'place' ? [where] : who;
    const entries = [
      ...(participants.includes(entity.key) ? [entity, ...joins.filter(({ at }) => compareAnchors(at, through) <= 0)] : []),
      ...joins.filter(({ key }) => participants.includes(key)),
    ];
    const phrase = nameText(text);
    return entries.some(
      ({ key, names }) =>
        key === who[0] ||
        names.some(({ text, at }) => {
          if (compareAnchors(at, through) > 0) return false;
          const name = nameText(text);
          return name.length > 0 && new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(name)}(?!${WORD_CHAR})`, 'iu').test(phrase);
        }),
    );
  });
}

function cardEvents(
  events: readonly ForkStoryGuideEvent[],
  entity: Entity,
  card: ForkStoryGuideCard,
  visible: (at: StoryGuideAnchor) => boolean,
  isEarlier: (event: ForkStoryGuideEvent) => boolean,
  ranks: ReadonlyMap<string, number>,
  earlierOnly: boolean,
  appearances: readonly StoryGuideAnchor[],
) {
  const cap = EVENT_VIEW_LIMIT[entity.kind];
  const person = hasPortrait({ kind: entity.kind, tier: card.tier });
  if (card.tier !== 'full' || (!person && cap === undefined)) return { recent: [], key: [], hidden: 0 };
  const matching = matchingCardEvents(events, entity, visible);
  const storyOrder = (a: ForkStoryGuideEvent, b: ForkStoryGuideEvent) => compareAnchors(a.at ?? a.through, b.at ?? b.through) || a.id - b.id;
  const order = (a: ForkStoryGuideEvent, b: ForkStoryGuideEvent) => compareAnchors(a.through, b.through) || storyOrder(a, b);
  const timeline = (a: ForkStoryGuideEvent, b: ForkStoryGuideEvent) =>
    Number(isEarlier(b)) - Number(isEarlier(a)) ||
    (isEarlier(a) && isEarlier(b) ? (ranks.get(a.strand ?? '') ?? Infinity) - (ranks.get(b.strand ?? '') ?? Infinity) : 0) ||
    storyOrder(a, b);
  if (person) {
    const latest = appearances.slice(-LATELY_STALE_UNITS);
    const recent = matching
      .filter(
        (event) =>
          !earlierOnly &&
          (!event.strand || (!event.earlier && !isEarlier(event))) &&
          latest.some((anchor) => compareAnchors(event.through, anchor) === 0),
      )
      .sort(order)
      .slice(-3);
    const major = matching.filter((event) => event.weight === 3 && !recent.includes(event)).sort(timeline);
    const key = [...new Set([...major.slice(0, PERSON_KEY_EVENTS_PER_END), ...major.slice(-PERSON_KEY_EVENTS_PER_END)])];
    return { recent, key, hidden: major.length - key.length };
  }
  const major = matching.filter(({ weight }) => weight === 3).slice(-VISIBLE_MAJOR_EVENTS_LIMIT);
  const remaining = (cap ?? 0) - major.length;
  const minor = remaining > 0 ? matching.filter(({ weight }) => weight === 2).slice(-remaining) : [];
  return { recent: [], key: [...major, ...minor].sort(timeline), hidden: 0 };
}

function tieDescription(
  tie: ForkStoryGuideTie,
  earlier: boolean,
  other: string,
  outgoing: boolean,
  chapter: (s: number) => string,
  visible: (anchor: StoryGuideAnchor) => boolean,
): string {
  const text = outgoing ? `${tie.label} ${other}` : `${other} ${tie.label} this entry`;
  const time = [earlier ? 'earlier' : '', tie.until && visible(tie.until) ? `until ${chapter(tie.until.s)}` : ''].filter(Boolean);
  return time.length ? `${text} (${time.join(', ')})` : text;
}

export function renderCardDescription(
  entity: Entity,
  card: ForkStoryGuideCard | undefined,
  events: readonly ForkStoryGuideEvent[],
  visible: (at: StoryGuideAnchor) => boolean,
  strands: readonly ForkStoryGuideStrand[] = [],
  entities: readonly Entity[] = [],
  ties: readonly ForkStoryGuideTie[] = [],
  chapter: (s: number) => string = (s) => `Chapter ${s + 1}`,
  chronicle?: StoryGuideChronicle,
): string {
  const sections: string[] = [];
  const versionAt = (section: ForkStoryGuideCard['sections'][number] | undefined) => {
    const version = section?.versions?.findLast(({ through }) => visible(through));
    return version && (!version.until || !visible(version.until)) ? version : undefined;
  };
  const textAt = (section: ForkStoryGuideCard['sections'][number] | undefined) => versionAt(section)?.text;
  const guise = entity.guise && visible(entity.guise.from) ? entity.guise : undefined;
  const nameAt = (entry: Pick<Entity, 'name' | 'names'> & Partial<Pick<Entity, 'joins'>>) => {
    const names = [...entry.names, ...(entry.joins ?? []).filter(({ at }) => visible(at)).flatMap(({ names }) => names)]
      .filter(({ at }) => visible(at))
      .sort((a, b) => compareAnchors(a.at, b.at));
    return names.find(({ text }) => text === entry.name)?.text ?? names[0]?.text;
  };
  const lineAt = (entry: Entity) => entry.lines.findLast(({ through }) => visible(through))?.text;
  const behind =
    guise?.of.flatMap(({ key, from }) => {
      const target = entities.find((entry) => entry.key === key);
      const name = target && visible(from) && nameAt(target);
      return name ? [name] : [];
    }) ?? [];
  const identities = entities.filter(
    (entry) =>
      entry.guise?.type === 'persona' && visible(entry.guise.from) && entry.guise.of.some(({ key, from }) => key === entity.key && visible(from)),
  );
  const invented = entities.filter(
    (entry) =>
      entry.guise?.type === 'invented' && visible(entry.guise.from) && entry.guise.of.some(({ key, from }) => key === entity.key && visible(from)),
  );
  const write = (label: string, text: string | undefined) => {
    if (text) sections.push(label ? `${label}: ${text}` : text);
  };
  const writeTies = () => {
    const own = new Set([entity.key, ...entity.joins.filter(({ at }) => visible(at)).map(({ key }) => key)]);
    const entries = new Map<string, Pick<Entity, 'name' | 'names'>>(
      entities.flatMap((entry) => [
        [entry.key, entry] as const,
        ...entry.joins.filter(({ at }) => !visible(at)).map((join) => [join.key, join] as const),
        ...entry.joins.filter(({ at }) => visible(at)).map(({ key }) => [key, entry] as const),
      ]),
    );
    const strandEarlier = (id: string) =>
      strands.find((strand) => strand.id === id)?.earlier.some(({ from, until }) => visible(from) && (!until || !visible(until))) ?? false;
    const tieEarlier = (tie: ForkStoryGuideTie) => (tie.strands?.length ? tie.strands.every(strandEarlier) : Boolean(tie.earlier));
    const lines = ties.flatMap((tie) => {
      if (!visible(tie.at)) return [];
      const outgoing = own.has(tie.a);
      if (!outgoing && !own.has(tie.b)) return [];
      const entry = entries.get(outgoing ? tie.b : tie.a);
      const name = entry && nameAt(entry);
      return name ? [tieDescription(tie, tieEarlier(tie), name, outgoing, chapter, visible)] : [];
    });
    if (lines.length) sections.push('Ties', ...lines.map((line) => `- ${line}`));
  };
  const writeTimeline = () => {
    const own = [entity.key, ...entity.joins.filter(({ at }) => visible(at)).map(({ key }) => key)];
    const notes = own
      .flatMap((key) => chronicle?.entities[key]?.timeline ?? [])
      .filter(({ note, at, through }) => note && visible(at) && visible(through))
      .sort((a, b) => compareAnchors(a.through, b.through) || compareAnchors(a.at, b.at));
    if (notes.length) sections.push('Timeline', ...notes.map(({ note }) => `- ${note}`));
  };
  const writeIdentities = () =>
    write(
      'Personas',
      identities
        .flatMap((entry) => {
          const name = nameAt(entry);
          if (!name) return [];
          const line = lineAt(entry);
          return [line ? `${name} (${line})` : name];
        })
        .join('; '),
    );
  if (guise?.type === 'invented') {
    sections.push('Invented');
    if (behind.length) sections.push(`Part of the cover story of ${behind.join(', ')}`);
    write('', lineAt(entity));
    write('', textAt(card?.sections.find(({ id }) => id === 'intro')));
    return sections.join('\n');
  }
  if (guise?.type === 'role') {
    sections.push('Role');
    if (behind.length) sections.push(`Played by ${behind.join(', ')}`);
  }
  if (!card) {
    if (guise?.type === 'persona' && behind.length) sections.push(`Identity of ${behind.join(', ')}`);
    else write('', lineAt(entity));
    writeIdentities();
    writeTimeline();
    writeTies();
    return sections.join('\n');
  }
  const fixed = entity.fixed ? entity.profiles?.findLast(({ through }) => visible(through))?.text : undefined;
  const portrait = hasPortrait({ kind: entity.kind, tier: card.tier });
  const byStrand = new Map(strands.map((strand) => [strand.id, strand]));
  const ranks = new Map(strands.map(({ id }, rank) => [id, rank]));
  const strandEarlier = (id: string, at = visible) =>
    byStrand.get(id)?.earlier.some(({ from, until }) => at(from) && (!until || !at(until))) ?? false;
  const factEarlier = ({ strand, earlier }: { strand?: string; earlier?: true }) =>
    strand && byStrand.has(strand) ? strandEarlier(strand) : Boolean(earlier);
  const eventEarlier = (event: ForkStoryGuideEvent) =>
    factEarlier(event) || Boolean(event.strand && event.earlier && !strandEarlier(event.strand, (at) => compareAnchors(at, event.through) <= 0));
  const heading = (id: string | undefined, personal: boolean) => {
    const strand = id && byStrand.get(id);
    if (!strand || !strandEarlier(strand.id)) return 'Earlier';
    const stage = personal && card.stages?.findLast(({ strand: key, from }) => key === id && visible(from))?.text;
    return timeLabel(stage || (strand.labelFrom && visible(strand.labelFrom) ? strand.label : undefined)) || 'Earlier';
  };
  const dated = card.strandAppearances?.filter(({ through }) => visible(through));
  const joined = entity.joins
    .filter(({ at }) => visible(at))
    .flatMap(({ card }) => card?.strandAppearances?.filter(({ through }) => visible(through)) ?? []);
  const sightings = [...(dated ?? []), ...joined];
  const earlierOnly = entity.kind === 'character' && sightings.length > 0 && sightings.every(({ strand }) => strandEarlier(strand));
  const earlierHeading = earlierOnly
    ? heading(sightings.reduce((latest, sighting) => (compareAnchors(sighting.through, latest.through) > 0 ? sighting : latest)).strand, true)
    : '';
  const appearances = dated
    ? dated
        .filter(({ strand, through }) => !strandEarlier(strand) && !strandEarlier(strand, (at) => compareAnchors(at, through) <= 0))
        .map(({ through }) => through)
    : (card.appearanceUnits?.filter(visible) ?? []);
  const { recent, key, hidden } = cardEvents(
    events,
    entity,
    card,
    visible,
    eventEarlier,
    ranks,
    earlierOnly,
    guise?.type === 'persona' ? [] : appearances,
  );
  const bullet = ({ text, claim }: ForkStoryGuideEvent) => `- ${text}${claim ? ' (claim)' : ''}`;
  const introVersion = versionAt(card.sections.find(({ id }) => id === 'intro'));
  const intro = introVersion?.text;
  const role = textAt(card.sections.find(({ id }) => id === 'role'));
  if (portrait) {
    const identity = entity.lines.findLast(({ through }) => visible(through))?.text;
    const opening = fixed || personOpening(identity, intro);
    if (opening) write(earlierHeading, opening);
    if (!fixed) {
      const evidence = introVersion?.points?.flatMap(({ text, evidence }) => {
        const visibleEvidence = evidence.filter(({ through }) => visible(through));
        return visibleEvidence.length
          ? [
              `- ${text}
${visibleEvidence.map(({ through, text, origin }) => `  - ${origin ? `Book ${origin.book}, ${origin.chapter}` : chapter(through.s)}: ${text}`).join('\n')}`,
            ]
          : [];
      });
      if (evidence?.length) write('Opening evidence', evidence.join('\n'));
    }
  } else if (fixed) {
    sections.push(fixed);
  } else if (guise?.type === 'persona') {
    write(earlierHeading, lineAt(entity));
  } else if (!intro) {
    write(earlierHeading, worldOpening(lineAt(entity), role));
  }
  const writeSection = (section: ForkStoryGuideCard['sections'][number]) => {
    if ((fixed && section.id === 'intro') || section.id === 'role') return;
    if (guise?.type !== 'persona' && (section.id === 'part' || section.id === 'story')) return;
    const label =
      guise?.type === 'persona' && section.id === 'nature'
        ? 'Manner'
        : guise?.type === 'persona' && section.id === 'bonds'
          ? 'Who knows, who is fooled'
          : section.label;
    if (section.type === 'text') {
      const text = textAt(section);
      write(section.id === 'intro' && earlierHeading ? earlierHeading : label, section.id === 'intro' ? worldOpening(text, role) : text);
      return;
    }
    const facts = section.facts?.filter(({ from, until }) => visible(from) && (!until || !visible(until))) ?? [];
    const plain = [...facts.map(({ text }) => text), ...(section.id === 'story' ? invented.map(nameAt).filter(Boolean) : [])].join('; ');
    if (!strands.length || entity.kind !== 'character' || earlierOnly) {
      write(label, plain);
      return;
    }
    const present = facts.filter((fact) => !factEarlier(fact)).map(({ text }) => text);
    if (['nature', 'bonds', 'skills'].includes(section.id)) {
      const past = facts.filter(factEarlier).map(({ strand, text }) => ({ strand: strand && byStrand.has(strand) ? strand : undefined, text }));
      const earlier = earlierFactGroups(past, [...ranks.keys(), undefined], (strand) => heading(strand, true)).flat();
      if (present.length || earlier.length) {
        if (present.length) write(label, present.join('; '));
        else sections.push(label);
        sections.push(...earlier);
      }
    } else {
      write(label, section.id === 'looks' ? present.join('; ') : plain);
    }
  };
  let nowDue = portrait && !earlierOnly && guise?.type !== 'persona';
  const writeNow = (lately?: ForkStoryGuideCard['sections'][number]) => {
    nowDue = false;
    const beforeNow = sections.length;
    if (lately) writeSection(lately);
    if (recent.length && sections.length === beforeNow) sections.push('Now');
    sections.push(...recent.map(bullet));
  };
  let personasWritten = false;
  for (const section of card.sections) {
    if (portrait && section.id === 'lately' && nowDue) writeNow(section);
    if (portrait && (section.id === 'intro' || section.id === 'lately')) continue;
    writeSection(section);
    if (section.id === 'bonds') {
      writeIdentities();
      personasWritten = true;
    }
  }
  if (!personasWritten) writeIdentities();
  if (nowDue) writeNow();
  if (invented.length && !card.sections.some(({ id }) => id === 'story')) write('Cover story', invented.map(nameAt).filter(Boolean).join('; '));
  const wearerKeys = new Set([entity.key, ...entity.joins.filter(({ at }) => visible(at)).map(({ key }) => key)]);
  const identityEvents = identities.flatMap((entry) => {
    const name = nameAt(entry);
    const items = matchingCardEvents(events, entry, visible).filter(({ who }) => !who.some((key) => wearerKeys.has(key)));
    return name && items.length ? [{ name, items }] : [];
  });
  if (key.length || identityEvents.length) {
    sections.push(entity.kind === 'place' ? 'Events here' : 'Key events');
    for (const earlier of [true, false]) {
      const group = key.filter((event) => eventEarlier(event) === earlier);
      if (earlier && group.length) {
        for (const strand of [...ranks.keys(), undefined]) {
          const items = group.filter((item) => (byStrand.has(item.strand ?? '') ? item.strand : undefined) === strand);
          if (items.length) sections.push(heading(strand, false), ...items.map(bullet));
        }
      } else {
        sections.push(...group.map(bullet));
      }
    }
    for (const { name, items } of identityEvents) sections.push(`As ${name}`, ...items.map(bullet));
    if (hidden) sections.push(`${hidden} more in the timeline`);
  }
  writeTimeline();
  writeTies();
  return sections.join('\n');
}
