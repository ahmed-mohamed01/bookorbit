import { describe, expect, it } from 'vitest';
import { peoplePrompt } from './people-prompt';
import { worldPrompt } from './world-prompts';
import { recordedEventText } from '../series/series-prompts';
import type { CardEvent } from './card-events';

describe('standalone people prompt', () => {
  it.each([
    ['present', true, false],
    ['present', false, false],
    ['present', true, true],
    ['earlier', true, false],
    ['earlier', false, true],
  ] as const)('keeps the %s request (events %s, guises %s) as stored', (timeline, withEvents, guises) => {
    const { system, schema, maxOutputTokens } = peoplePrompt('', timeline, withEvents, guises);
    expect(maxOutputTokens).toBe(4000);
    expect(system).toMatchSnapshot('system');
    expect(schema).toMatchSnapshot('schema');
  });
});

describe('series people prompt', () => {
  const request = peoplePrompt('', 'present', true, false, true);

  it('asks for events before people in the schema and the closing line', () => {
    expect.soft(Object.keys((request.schema as { properties: object }).properties)).toEqual(['events', 'people']);
    expect.soft(request.system).toContain('Answer with JSON only as {"events":[],"people":[]}');
    expect(request.system).not.toContain('{"people":[],"events":[]}');
  });

  it('writes every worked answer events first', () => {
    const answers = request.system.split('\n').filter((line) => line.startsWith('{"'));
    expect.soft(answers).toHaveLength(3);
    for (const line of answers) expect.soft(line.startsWith('{"events":')).toBe(true);
  });

  it('shows an E link, a P link and a null follows in the series example', () => {
    const worked = request.system.split('\n').find((line) => line.includes('"follows":"P2"')) ?? '';
    expect.soft(request.system).toMatch(/Recorded events:\nE7 .*\nE8 /);
    expect.soft(worked).toContain('"follows":"E7"');
    expect.soft(worked).toContain('"follows":null');
    expect(worked).toContain('"because":"new 1"');
  });

  it('accepts E and P labels in follows and because, and new N only in because', () => {
    const schema = JSON.stringify(request.schema);
    expect.soft(schema).toContain(JSON.stringify({ type: ['string', 'null'], pattern: '^(E|P)[1-9][0-9]*$' }));
    expect.soft(schema).toContain(JSON.stringify({ type: ['string', 'null'], pattern: '^(E[1-9][0-9]*|P[1-9][0-9]*|new [1-9][0-9]*)$' }));
    expect(schema).not.toContain('"integer","string"');
  });

  it('keeps the people-only series request people first', () => {
    const peopleOnly = peoplePrompt('', 'present', false, false, true);
    expect.soft(Object.keys((peopleOnly.schema as { properties: object }).properties)).toEqual(['people']);
    expect(peopleOnly.system).toContain('Answer with JSON only as {"people":[]}.');
  });
});

it('prints earlier-book events without a chapter', () => {
  const origin = { book: 1, chapter: 'ch. 60', at: { s: 0, end: true as const } };
  const event: CardEvent = {
    n: -1,
    unit: 0,
    who: [0],
    where: null,
    quote: null,
    era: 'present',
    weight: 2,
    text: 'Nera Vale wins a seat on the council.',
    origin,
    promptId: 'P1',
  };
  const text = recordedEventText([event, { ...event, n: 12, origin: undefined, promptId: undefined }]);
  expect.soft(text).toContain('E12 (2) Nera Vale wins');
  expect.soft(text).toContain('P1 (Book 1) Nera Vale wins');
  expect(text).not.toContain('ch.');
});

it('states the world fact limit once', () => {
  for (const series of [false, true]) {
    const { system } = worldPrompt(['place', 'object', 'group'], '', false, series);
    expect.soft(system).not.toContain('At most At most');
  }
});

it('writes no em dash in any prompt', () => {
  const systems = [
    ...(['present', 'earlier'] as const).flatMap((timeline) =>
      [false, true].flatMap((withEvents) => [false, true].flatMap((series) => peoplePrompt('', timeline, withEvents, true, series).system)),
    ),
    worldPrompt(['place', 'object', 'group'], '', false, true).system,
    worldPrompt(['place', 'object', 'group'], '', true).system,
  ];
  for (const system of systems) expect.soft(system).not.toContain(String.fromCharCode(0x2014));
});
