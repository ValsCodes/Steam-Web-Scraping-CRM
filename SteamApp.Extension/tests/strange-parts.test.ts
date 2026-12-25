// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { parseAttributes } from '../src/tf2/attribute-parser';
import { strangeParts } from '../src/tf2/strange-parts';
import { badges } from '../src/ui/attribute-badges';

test('all 48 parts have unique local images, recognized counters and EUR ranges', () => {
  expect(strangeParts).toHaveLength(48);
  expect(new Set(strangeParts.map(p => p.id)).size).toBe(48);
  expect(new Set(strangeParts.map(p => p.icon)).size).toBe(48);
  expect(strangeParts.filter(p => p.keys > 1)).toHaveLength(19);
  for (const part of strangeParts) {
    expect(part.icon).toMatch(/^data:image\/png;base64,iVBOR/);
    expect(part.eur).toMatch(/^\d+\.\d{2} - \d+\.\d{2} EUR$/);
    const [low, high] = part.eur.split(' - ').map(n => parseFloat(n));
    expect(low).toBeLessThanOrEqual(high!);
    expect(parseAttributes([{ value: '(' + part.counter + ': 0)' }]).parts).toEqual([part]);
  }
});

test('one key is red, even when rounding would hide a difference', () => {
  const parts = [1.001, 1, 0.999].map(keys => ({ ...strangeParts[0]!, keys }));
  const group = badges({ parts, sheen: null, killstreaker: null });
  expect([...group.querySelectorAll('[role="img"]')].map(img => img.className))
    .toEqual(['tf2ks-green', 'tf2ks-red', 'tf2ks-red']);
});

test('recognizes observed weapon and cosmetic lines independently of the primary counter', () => {
  const weapon = parseAttributes([{ value: 'Strange Rocket Launcher - Kills: 0' },
    { value: '(Kills Under A Full Moon: 0)' }, { value: '(Kills While Explosive-Jumping: 0)' },
    { value: 'Sheen: Villainous Violet' }], 'Strange Specialized Killstreak Black Box');
  expect(weapon.parts?.map(p => p.name)).toEqual(['Kills While Explosive Jumping', 'Full Moon Kills']);
  const hat = parseAttributes([{ value: '(Buildings Destroyed: 56)' }], 'Strange Hong Kong Cone');
  expect(hat.parts?.[0]?.name).toBe('Buildings Destroyed');
});
