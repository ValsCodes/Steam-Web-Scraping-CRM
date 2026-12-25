// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://steamcommunity.com/id/example/inventory/#440"}
import { beforeEach, expect, test } from 'vitest';
import { inventoryReader } from '../src/steam/inventory';
import { watch } from '../src/steam/watch';

function makeTile(id: string, value: string) {
  const tile = document.createElement('div');
  tile.className = 'item app440 context2 activeInfo';
  tile.id = '440_2_' + id;
  const link = document.createElement('a');
  link.className = 'inventory_item_link';
  link.href = '#' + tile.id;
  tile.append(document.createElement('img'), link);
  const description = { appid: 440, market_hash_name: 'Specialized Killstreak Knife',
    descriptions: [{ value }] };
  const rgItem = { appid: 440, contextid: '2', assetid: id, description };
  Object.assign(tile, { rgItem });
  document.body.append(tile);
  return { tile, link, rgItem };
}

beforeEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, '', '/id/example/inventory/#440');
});

test.each(['/id/example/inventory', '/profiles/76561198000000000/inventory/?l=english#440'])(
  'matches each individual tile on %s', path => {
    history.replaceState(null, '', path);
    const a = makeTile('9007199254740992', 'Sheen: Mean Green');
    const b = makeTile('9007199254740993', 'Sheen: Villainous Violet');
    const recipe = makeTile('42', '(Killstreaker: Tornado, Sheen: Hot Rod)');
    recipe.rgItem.description.market_hash_name = 'Professional Killstreak Knife Kit Fabricator';
    const matches = inventoryReader()();
    expect(matches.get(a.tile)?.sheen).toBe('Mean Green');
    expect(matches.get(b.tile)?.sheen).toBe('Villainous Violet');
    expect(matches.get(recipe.tile)).toEqual({ sheen: 'Hot Rod', killstreaker: 'Tornado' });
  });

test('skips missing or inconsistent metadata and unrelated pages', () => {
  const read = inventoryReader();
  makeTile('1', 'Sheen: Hot Rod').rgItem.assetid = '2';
  makeTile('2', 'Sheen: Hot Rod').link.href = '#440_2_1';
  makeTile('3', 'Sheen: Hot Rod').rgItem.appid = 730;
  makeTile('4', 'Sheen: Hot Rod').rgItem.contextid = '1';
  makeTile('5', 'Sheen: Hot Rod').rgItem.description.appid = 730;
  makeTile('6', 'Killstreaks Active');
  Object.assign(makeTile('7', 'Sheen: Hot Rod').tile, { rgItem: undefined });
  expect(read().size).toBe(0);
  history.replaceState(null, '', '/id/example/inventory/history');
  makeTile('8', 'Sheen: Hot Rod');
  expect(read().size).toBe(0);
});

test('handles late tiles, hover through the link, reuse and cleanup', async () => {
  const tick = () => new Promise(resolve => setTimeout(resolve, 65));
  const stop = watch();
  try {
    await tick();
    const { tile, link, rgItem } = makeTile('55', 'Sheen: Hot Rod');
    await tick();
    expect(tile.querySelectorAll('.tf2ks-group')).toHaveLength(1);
    link.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Sheen: Hot Rod');
    tile.id = '440_2_56';
    await tick();
    expect(tile.querySelector('.tf2ks-group')).toBeNull();
    rgItem.assetid = '56';
    rgItem.description.descriptions = [{ value: 'Sheen: Team Shine' }, { value: 'Killstreaker: Flames' }];
    link.href = '#' + tile.id;
    await tick();
    expect(tile.querySelectorAll('.tf2ks-group > span')).toHaveLength(2);
    expect(tile.querySelector('[aria-label="Sheen: Team Shine"]')).toBeTruthy();
  } finally { stop(); }
  expect(document.querySelector('.tf2ks-group')).toBeNull();
});

test('shows a hat without a sheen and clears its tooltip when parts change', async () => {
  const { tile, link, rgItem } = makeTile('51', '(Medics Killed: 0)');
  rgItem.description.market_hash_name = 'Strange Federal Casemaker';
  const tick = () => new Promise(resolve => setTimeout(resolve, 65));
  const stop = watch();
  try {
    await tick();
    link.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Medics Killed: 2.03 - 2.22 EUR');
    rgItem.description.descriptions[0]!.value = '(Revenges: 7)';
    tile.classList.add('selected');
    await tick();
    expect(document.querySelector('.tf2ks-tip')).toBeNull();
    expect(tile.querySelectorAll('.tf2ks-parts > span')).toHaveLength(1);
    expect(tile.querySelector('.tf2ks-red')?.getAttribute('aria-label')?.split(':')[0]).toBe('Revenge Kills');
  } finally { stop(); }
});

test('Steam inventory image sizing only applies to the artwork, even with multiple parts', async () => {
  const { tile, link, rgItem } = makeTile('77', '(Allied Healing Done: 0)');
  const stop = watch();
  try {
    await new Promise(resolve => setTimeout(resolve, 65));
    expect(tile.querySelectorAll('img')).toHaveLength(1);
    const healing = tile.querySelector<HTMLElement>('.tf2ks-parts > [role="img"]')!;
    expect(healing.style.backgroundImage).toContain('data:image/png;base64,');
    link.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Allied Healing Done: 2.86 - 3.32 EUR');
    rgItem.description.descriptions.push({ value: '(Airborne Enemy Kills: 0)' });
    tile.classList.add('selected');
    await new Promise(resolve => setTimeout(resolve, 65));
    expect(tile.querySelectorAll('img')).toHaveLength(1);
    expect(tile.querySelectorAll('.tf2ks-parts > [role="img"]')).toHaveLength(2);
    expect(tile.querySelector('[aria-label^="Airborne Enemies Killed:"]')).toBeTruthy();
  } finally { stop(); }
});
