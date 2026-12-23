// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://steamcommunity.com/market/listings/440/Professional%20Killstreak%20Rocket%20Launcher"}
import { expect, test } from 'vitest';
import { watch } from '../src/steam/watch';
import { listingReader } from '../src/steam/listings';
import { badges } from '../src/ui/attribute-badges';
import { effects, sheens } from '../src/tf2/attribute-parser';

// Reduced React/DOM test doubles with observed Rocket Launcher pairs and synthetic IDs.
function card(id: string, sheen: string, effect: string) {
  const link = document.createElement('a');
  link.href = '?detail=' + id;
  const image = document.createElement('div');
  image.style.backgroundImage = 'url("https://example.invalid/economy/image/example")';
  link.append(image);
  const listing = {
    listingid: id,
    asset: { assetid: '123' + id, appid: 440 },
    description: {
      appid: 440, market_hash_name: 'Professional Killstreak Rocket Launcher',
      descriptions: [{ value: 'Killstreaker: ' + effect }, { value: 'Sheen: ' + sheen }],
    },
  };
  Object.assign(image, { __reactFiber$test: { return: { memoizedProps: { listing } } } });
  return { link, image, listing };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 55));
test('mount, reorder, replace, remove stale badges and disconnect', async () => {
  const a = card('9007199254740992', 'Mean Green', 'Cerebral Discharge');
  const b = card('9007199254740993', 'Villainous Violet', 'Incinerator');
  document.body.replaceChildren(a.link, b.link);
  const stop = watch();
  try {
    await tick();
    expect(document.querySelectorAll('.tf2ks-group')).toHaveLength(2);
    const overlay = document.createElement('span');
    a.link.append(overlay);
    overlay.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Sheen: Mean Green');
    document.dispatchEvent(new Event('scroll'));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    document.body.prepend(b.link);
    a.link.append(document.createElement('span'));
    await tick();
    expect([...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label')))
      .toEqual(['Sheen: Villainous Violet', 'Killstreaker: Incinerator', 'Sheen: Mean Green', 'Killstreaker: Cerebral Discharge']);
    a.link.href = '?detail=99';
    b.link.replaceWith(card('77', 'Team Shine', 'Fire Horns').link);
    await tick();
    expect(a.image.childElementCount).toBe(0);
    expect(document.querySelectorAll('.tf2ks-group')).toHaveLength(1);
    expect(document.querySelector('[aria-label="Killstreaker: Fire Horns"]')).toBeTruthy();
  } finally { stop(); }
  expect(document.querySelector('.tf2ks-group')).toBeNull();
});

test('rejects missing data, changed app, unverified links and pages', () => {
  const read = listingReader();
  const a = card('12', 'Team Shine', 'Flames');
  document.body.replaceChildren(a.link);
  expect(read().size).toBe(1);
  a.listing.asset.appid = 730;
  expect(read().size).toBe(0);
  a.listing.asset.appid = 440;
  for (const href of ['?detail=13', '?detail=12&detail=13', 'https://example.org/?detail=12']) {
    a.link.href = href;
    expect(read().size).toBe(0);
  }
  a.link.href = '?detail=12';
  a.listing.description.descriptions = [];
  expect(read().size).toBe(0);
  const original = location.href;
  history.replaceState(null, '', '/market/listings/730/test');
  document.body.replaceChildren(card('123', 'Team Shine', 'Flames').link);
  expect(read().size).toBe(0);
  history.replaceState(null, '', original);
});

test('seven colors, seven distinct symbols and no markup from untrusted text', () => {
  expect(new Set(sheens.map(sheen => badges({ sheen, killstreaker: null }).firstElementChild?.getAttribute('style'))).size).toBe(7);
  expect(new Set(effects.map(killstreaker => badges({ sheen: null, killstreaker }).querySelector('path')?.getAttribute('d'))).size).toBe(7);
  document.body.replaceChildren(card('8', '<svg onload=alert(1)>', 'unknown').link);
  expect(listingReader()().size).toBe(0);
});
