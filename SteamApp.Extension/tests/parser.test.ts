import { expect, test } from 'vitest';
import { effects, parseAttributes, sheens } from '../src/tf2/attribute-parser';

const lines = (...values: string[]) => values.map(value => ({ name: 'attribute', value }));
for (const sheen of sheens) {
  test(sheen + ' alone and all seven pairings', () => {
    const single = { sheen, killstreaker: null };
    expect(parseAttributes(lines('Sheen: ' + sheen))).toEqual(single);
    expect(parseAttributes(lines('(Sheen: ' + sheen + ')'), true)).toEqual(single);
    for (const killstreaker of effects) {
      const pair = { sheen, killstreaker };
      const a = 'Killstreaker: ' + killstreaker;
      const b = 'Sheen: ' + sheen;
      expect(parseAttributes(lines(a, b, 'Killstreaks Active'))).toEqual(pair);
      expect(parseAttributes(lines('Sheen: Hot Rod', '(' + a + ', ' + b + ')'), true)).toEqual(pair);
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
