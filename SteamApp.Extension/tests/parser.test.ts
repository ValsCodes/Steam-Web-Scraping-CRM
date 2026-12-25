import { expect, test } from 'vitest';
import { effects, parseAttributes, sheens } from '../src/tf2/attribute-parser';

const lines = (...values: string[]) => values.map(value => ({ name: 'attribute', value }));
for (const sheen of sheens) {
  test(sheen + ' alone and all seven pairings', () => {
    const single = { sheen, killstreaker: null };
    expect(parseAttributes(lines('Sheen: ' + sheen))).toEqual(single);
    expect(parseAttributes(lines('(Sheen: ' + sheen + ')'), 'Professional Killstreak Knife Kit Fabricator')).toEqual(single);
    for (const killstreaker of effects) {
      const pair = { sheen, killstreaker };
      const a = 'Killstreaker: ' + killstreaker;
      const b = 'Sheen: ' + sheen;
      expect(parseAttributes(lines(a, b, 'Killstreaks Active'))).toEqual(pair);
      expect(parseAttributes(lines('Sheen: Hot Rod', '(' + a + ', ' + b + ')'), 'Professional Killstreak Knife Kit Fabricator')).toEqual(pair);
    }
  });
}

test('ignores malformed, unrelated, translated and ambiguous values', () => {
  for (const data of [null, {}, [null, { value: 42 }], lines('Unusual Effect: Flames',
    'Killstreaks Active', 'Sheen: Mandarin', 'Блеск: Командный блеск', 'Note: Sheen: Team Shine'),
    lines('Sheen: Mean Green', 'Sheen: Hot Rod')]) {
    expect(parseAttributes(data)).toEqual({ sheen: null, killstreaker: null });
  }
  expect(parseAttributes(lines(' killstreaker: FLAMES '))).toEqual({ sheen: null, killstreaker: 'Flames' });
  expect(parseAttributes(lines('+40% cloak duration', 'Sheen: Villainous Violet', 'Killstreaks Active')))
    .toEqual({ sheen: 'Villainous Violet', killstreaker: null });
});

test('recognizes applied counters once, preserves ties and ignores the base score', () => {
  const result = parseAttributes(lines('Strange Rocket Launcher - Kills: 0', '(Headshot Kills: 0)',
    '(Teammates Extinguished: 123)', '    Damage Dealt: 1,023', '(Damage Dealt: 1,023)', 'Sheen: Team Shine'));
  expect(result.parts?.map(p => p.name)).toEqual(['Damage Dealt', 'Headshot Kills', 'Teammates Extinguished']);
  expect(result.sheen).toBe('Team Shine');
});

test('rejects invalid counters, markup, unrelated scores and oversized descriptions', () => {
  const data = lines('Kills: 0', '(Points Scored: 5)', '(Assists: 6)', 'Strange Part: Damage Dealt',
    'Damage Dealt: -2', 'Dominations: 0 extra', '(Damage Dealt: 1', 'Note: Damage Dealt: 5',
    'Damage Dealt: 5<img>', 'Damage Dealt: 1,2', ' '.repeat(256) + 'Dominations: 0');
  expect(parseAttributes(data).parts).toBeUndefined();
  expect(parseAttributes(Array(513).fill({ value: '(Damage Dealt: 1)' })).parts).toBeUndefined();
});

test('excludes tools while preserving their own effects', () => {
  for (const name of ['Specialized Killstreak Knife Kit', 'Professional Killstreak Knife Kit Fabricator',
    'Strange Part: Damage Dealt']) {
    const sheen = name.endsWith('Fabricator') ? '(Sheen: Hot Rod)' : 'Sheen: Hot Rod';
    const result = parseAttributes(lines('(Damage Dealt: 0)', sheen), name);
    expect(result.parts).toBeUndefined();
    expect(result.sheen).toBe('Hot Rod');
  }
});
