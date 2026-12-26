import { describe, expect, it } from 'vitest';

import { robotsAllows } from './goodreads-robots';

describe('Goodreads robots rules', () => {
  it('honors longer exceptions and exact endpoints', () => {
    const rules = 'User-agent: *\nDisallow: /shelf/*\nAllow: /shelf/show/litrpg$\nDisallow: /book/similar/';
    expect(robotsAllows(rules, '/shelf/show/litrpg')).toBe(true);
    expect(robotsAllows(rules, '/shelf/show/litrpg?x=1')).toBe(false);
    expect(robotsAllows(rules, '/shelf/show/progression-fantasy')).toBe(false);
    expect(robotsAllows(rules, '/book/similar/42')).toBe(false);
    expect(robotsAllows(rules, '/choiceawards/fantasy')).toBe(true);
  });

  it('applies equally specific rules from every matching group', () => {
    const rules = 'User-agent: *\nDisallow: /\nUser-agent: BookOrbit\nDisallow: /a\nUser-agent: bookorbit\nAllow: /a';
    expect(robotsAllows(rules, '/a')).toBe(true);
  });
});
