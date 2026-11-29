import type { ForkStoryGuideCardSection, ForkStoryGuideTie, StoryGuideAnchor } from '@bookorbit/types';
import { compareAnchors } from '../../../story-guides/fixes/apply-fixes';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import type { PlusStoryGuidePayload } from '../passage-count';

type CardEntity = PlusStoryGuidePayload['entities'][number];

type NamedEntry = Pick<CardEntity, 'key' | 'name' | 'names'> & { kind: CardEntity['kind'] };
type Fact = NonNullable<ForkStoryGuideCardSection['facts']>[number];

export function addWorldTieSections(entities: CardEntity[], ties: readonly ForkStoryGuideTie[]): CardEntity[] {
  const entries = new Map<string, NamedEntry>(
    entities.flatMap((entity) => [[entity.key, entity] as const, ...entity.joins.map((join) => [join.key, { ...join, kind: entity.kind }] as const)]),
  );
  const memberKeys = new Map<string, Set<string>>();
  for (const entity of entities) {
    for (const entry of [entity, ...entity.joins]) {
      for (const { text } of entry.names) {
        const key = nameKey(text);
        const ids = memberKeys.get(key) ?? new Set<string>();
        ids.add(entity.key);
        memberKeys.set(key, ids);
      }
    }
  }
  const rootKeys = new Map(entities.flatMap((entity) => [entity, ...entity.joins].map(({ key }) => [key, entity.key] as const)));
  const members = new Map<string, ForkStoryGuideTie[]>();
  const related = new Map<string, ForkStoryGuideTie[]>();
  const add = (index: typeof members, key: string, tie: ForkStoryGuideTie) => {
    const list = index.get(key) ?? [];
    list.push(tie);
    index.set(key, list);
  };
  const worldKind = (key: string) => entries.get(key)?.kind;
  const world = (key: string) => worldKind(key) === 'place' || worldKind(key) === 'group';
  for (const tie of ties) {
    if (tie.type === 'member_of' && worldKind(tie.b) === 'group') add(members, tie.b, tie);
    if (worldKind(tie.a) === 'place' && world(tie.b)) add(related, tie.a, tie);
    if (worldKind(tie.b) === 'place' && world(tie.a)) add(related, tie.b, tie);
  }
  const attach = <T extends Pick<CardEntity, 'key' | 'card'>>(entry: T): T => {
    const sections = [...(entry.card?.sections ?? [])];
    const memberSection = sections.find(({ id }) => id === 'members');
    const memberTies = members.get(entry.key) ?? [];
    const modelMembers = memberSection?.facts ?? [];
    const known = new Map<string, Fact>();
    for (const tie of memberTies) {
      const member = entries.get(tie.a);
      if (!member) continue;
      const shown = member.names.filter(({ at }) => compareAnchors(at, tie.at) <= 0);
      const name = shown.find(({ text }) => text === member.name) ?? shown[0] ?? member.names[0];
      if (!name) continue;
      const from = compareAnchors(name.at, tie.at) > 0 ? name.at : tie.at;
      const fact = { from, text: name.text };
      const memberKey = `entry:${rootKeys.get(tie.a) ?? tie.a}`;
      const prior = known.get(memberKey);
      if (!prior || compareAnchors(from, prior.from) < 0) known.set(memberKey, fact);
    }
    const modelByName = new Map<string, Fact[]>();
    for (const fact of modelMembers) {
      const key = nameKey(fact.text.split(':', 1)[0]);
      const ids = memberKeys.get(key);
      const name = ids?.size === 1 ? `entry:${[...ids][0]}` : `name:${key}`;
      const history = modelByName.get(name) ?? [];
      history.push(fact);
      modelByName.set(name, history);
    }
    const facts = [...modelByName.values()].flatMap((history) =>
      [...history]
        .sort((a, b) => compareAnchors(a.from, b.from))
        .flatMap((fact, index, versions) => {
          const next = versions[index + 1]?.from;
          if (next && compareAnchors(next, fact.from) === 0) return [];
          return [next && (!fact.until || compareAnchors(next, fact.until) < 0) ? { ...fact, until: next } : fact];
        }),
    );
    for (const [key, first] of known) {
      const model = modelByName
        .get(key)
        ?.reduce<StoryGuideAnchor | undefined>(
          (earliest, { from }) => (!earliest || compareAnchors(from, earliest) < 0 ? from : earliest),
          undefined,
        );
      if (!model || compareAnchors(first.from, model) < 0) facts.push({ ...first, ...(model && { until: model }) });
    }
    if (facts.length || memberSection) {
      const section: ForkStoryGuideCardSection = { id: 'members', label: 'Known members', type: 'facts', facts };
      if (memberSection) sections[sections.indexOf(memberSection)] = section;
      else sections.push(section);
    }
    const neighbors = new Map<string, Fact>();
    for (const tie of related.get(entry.key) ?? []) {
      const other = entries.get(tie.a === entry.key ? tie.b : tie.a);
      if (!other || other.key === entry.key) continue;
      const name =
        other.names.find(({ at, text }) => text === other.name && compareAnchors(at, tie.at) <= 0) ??
        other.names.find(({ at }) => compareAnchors(at, tie.at) <= 0) ??
        other.names[0];
      if (!name) continue;
      const from = compareAnchors(name.at, tie.at) > 0 ? name.at : tie.at;
      const prior = neighbors.get(other.key);
      if (!prior || compareAnchors(from, prior.from) < 0) neighbors.set(other.key, { from, text: name.text });
    }
    if (neighbors.size) sections.push({ id: 'related', label: 'Related places and groups', type: 'facts', facts: [...neighbors.values()] });
    return sections.length ? { ...entry, card: { ...(entry.card ?? { v: 1, tier: 'brief' }), sections } } : entry;
  };
  return entities.map((entity) => ({ ...attach(entity), joins: entity.joins.map(attach) }));
}
