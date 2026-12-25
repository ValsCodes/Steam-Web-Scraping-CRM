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

test('keeps part rows independent when offers have identical killstreak effects', async () => {
  const a = card('22', 'Hot Rod', 'Flames');
  const b = card('23', 'Hot Rod', 'Flames');
  a.listing.description.descriptions.push({ value: '(Revenges: 0)' }, { value: '(Damage Dealt: 9)' },
    { value: '(Scouts Killed: 0)' });
  b.listing.description.descriptions.push({ value: '(Gib Kills: 9)' });
  document.body.replaceChildren(a.link, b.link);
  const stop = watch();
  try {
    await tick();
    const icons = [...a.image.querySelectorAll<HTMLElement>('.tf2ks-parts > span')];
    expect(icons.map(icon => icon.getAttribute('aria-label')?.split(':')[0])).toEqual(['Damage Dealt', 'Scouts Killed', 'Revenge Kills']);
    expect(icons.map(icon => icon.className)).toEqual(['tf2ks-green', 'tf2ks-green', 'tf2ks-red']);
    expect(b.image.querySelector('.tf2ks-parts > span')?.getAttribute('aria-label')?.split(':')[0]).toBe('Gib Kills');
    icons[1]!.getBoundingClientRect = () => new DOMRect(10, 10, 12, 12);
    a.link.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 15, clientY: 15 }));
    expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Scouts Killed: 1.85 - 2.22 EUR');
    a.listing.description.descriptions.splice(2);
    a.link.append(document.createElement('span'));
    await tick();
    expect(a.image.querySelector('.tf2ks-parts')).toBeNull();
    expect(a.image.querySelectorAll('[aria-label]')).toHaveLength(2);
  } finally { stop(); }
});

function openOffer() {
  const panel = document.createElement('div');
  panel.setAttribute('role', 'dialog');
  panel.innerHTML = `
    <div><div><div id="zoom">
      <img alt="" src="https://community.steamstatic.com/economy/image/example">
      <div><svg><path></path></svg></div>
    </div></div></div>
    <div>
      <div><h2><span>Strange Specialized Killstreak Backburner</span></h2><button>Copy link</button></div>
      <div><a href="https://store.steampowered.com/app/440/Team_Fortress_2">Team Fortress 2</a>
        <span>Strange Flame Thrower - Kills: 0</span></div>
      <div role="separator"></div><div><button>Buy</button></div>
      <div role="separator"></div>
      <div id="details">
        <div style="--white-space: pre-line">(Critical Kills: 0)</div>
        <div style="--white-space: pre-line">(Teammates Extinguished: 0)</div>
        <div style="--white-space: pre-line">(Projectiles Reflected: 0)</div>
        <div style="--white-space: pre-line">Sheen: Team Shine</div>
      </div>
    </div>`;
  document.body.append(panel);
  return panel;
}

test('opening, changing and closing a listing dialog keeps its badges separate from the row', async () => {
  const row = card('88', 'Mean Green', 'Flames');
  document.body.replaceChildren(row.link);
  const stop = watch();
  try {
    await tick();
    const dialog = openOffer();
    await tick();
    const zoom = dialog.querySelector('#zoom')!;
    expect([...zoom.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label'))).toEqual([
      'Sheen: Team Shine', 'Teammates Extinguished: 4.52 - 4.80 EUR',
      'Projectiles Reflected: 4.06 - 4.25 EUR', 'Critical Kills: 1.85 - 2.31 EUR',
    ]);
    zoom.querySelector('path')!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Sheen: Team Shine');
    dialog.querySelector('#details')!.innerHTML =
      '<div style="--white-space: pre-line">Killstreaker: Tornado</div>';
    await tick();
    expect(zoom.querySelectorAll('[aria-label]')).toHaveLength(1);
    expect(zoom.querySelector('[aria-label="Killstreaker: Tornado"]')).toBeTruthy();
    expect(document.querySelector('.tf2ks-tip')).toBeNull();
    dialog.remove();
    await tick();
    expect(zoom.querySelector('.tf2ks-group')).toBeNull();
    expect(row.image.querySelector('[aria-label="Sheen: Mean Green"]')).toBeTruthy();
  } finally { stop(); }
});

test('unlabelled dialog artwork requires a unique image and local TF2 details', async () => {
  document.body.replaceChildren();
  const panel = openOffer();
  panel.removeAttribute('role');
  const img = panel.querySelector('img')!;
  const extra = img.cloneNode() as HTMLImageElement;
  img.after(extra);
  const stop = watch();
  try {
    await tick();
    expect(panel.querySelector('.tf2ks-group')).toBeNull();
    extra.remove();
    await tick();
    expect(panel.querySelectorAll('.tf2ks-group')).toHaveLength(1);
    panel.querySelector('a')!.href = 'https://store.steampowered.com/app/4400/';
    await tick();
    expect(panel.querySelector('.tf2ks-group')).toBeNull();
  } finally { stop(); }
});

test('header and open offer use their own descriptions despite identical artwork', async () => {
  document.body.innerHTML = `
    <div><div id="hero"><div style="--img-url: url(example)"></div>
      <img alt="" src="https://community.steamstatic.com/economy/image/example"></div>
      <div><div><div><div><div>
        <h2>Strange Specialized Killstreak Backburner</h2>
        <div><a href="https://steamcommunity.com/market/search?appid=440">Team Fortress 2</a></div>
        <div><div style="--white-space: pre-line">Sheen: Deadly Daffodil</div></div>
      </div></div></div></div></div>
    </div>`;
  const panel = openOffer();
  const stop = watch();
  try {
    await tick();
    const hero = document.querySelector('#hero')!;
    expect(hero.querySelector('[aria-label="Sheen: Deadly Daffodil"]')).toBeTruthy();
    expect(hero.querySelector('.tf2ks-parts')).toBeNull();
    expect(panel.querySelector('[aria-label="Sheen: Team Shine"]')).toBeTruthy();
    document.querySelector('a')!.href = '/market/search?appid=730';
    await tick();
    expect(hero.querySelector('.tf2ks-group')).toBeNull();
    expect(panel.querySelector('.tf2ks-group')).toBeTruthy();
  } finally { stop(); }
});

test('My Listings pairs each unlinked thumbnail with its own TF2 sell order', async () => {
  document.body.innerHTML = '<div><h2>Selling - My Listings</h2></div>';
  function sellRow(id: string, value: string) {
    const row = document.createElement('div');
    row.innerHTML = `<div><div><img alt="" src="https://community.steamstatic.com/economy/image/example"
      style="--width: 48px; --height: 48px"><div><span>Professional Killstreak Rocket Launcher</span>
      <span>Team Fortress 2</span></div></div></div><div><button>Modify</button></div>`;
    const image = row.querySelector('img')!;
    const description = { appid: 440, classid: id, market_hash_name: 'Professional Killstreak Rocket Launcher',
      descriptions: [{ value }] };
    const order = { appid: 440, classid: id, assetid: '23' + id, listingid: '44' + id };
    Object.assign(image, { __reactFiber$test: { return: { memoizedProps: { appid: 440, description },
      return: { memoizedProps: { order } } } } });
    document.body.append(row);
    return { row, image, order, description };
  }
  const a = sellRow('11', 'Sheen: Hot Rod');
  const b = sellRow('12', '(Critical Kills: 0)');
  const bad = sellRow('13', 'Sheen: Mean Green');
  bad.order.classid = '11';
  const buy = sellRow('14', 'Sheen: Team Shine');
  buy.order.listingid = '';
  const stop = watch();
  try {
    await tick();
    expect(document.querySelectorAll('.tf2ks-group')).toHaveLength(2);
    expect(a.image.parentElement?.querySelector('[aria-label="Sheen: Hot Rod"]')).toBeTruthy();
    expect(b.row.querySelector('.tf2ks-green')?.getAttribute('aria-label')?.split(':')[0]).toBe('Critical Kills');
    b.image.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Critical Kills: 1.85 - 2.31 EUR');
    b.order.appid = 730;
    a.description.market_hash_name = 'Another weapon';
    document.body.prepend(b.row);
    await tick();
    expect(document.querySelector('.tf2ks-group')).toBeNull();
  } finally { stop(); }
});
