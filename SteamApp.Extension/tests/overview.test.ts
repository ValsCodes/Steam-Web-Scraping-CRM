// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://steamcommunity.com/market/"}
import { beforeEach, expect, test } from 'vitest';
import { listingReader } from '../src/steam/listings';
import { watch } from '../src/steam/watch';

const name = 'Professional Killstreak Rocket Launcher';
const description = (sheen: string) => ({
  appid: 440, market_hash_name: name,
  descriptions: [{ value: 'Sheen: ' + sheen }, { value: 'Killstreaker: Tornado' }],
});

// Synthetic metadata, with the 44px image link shape from Active Sell Listings.
function imageLink(props: object) {
  const link = document.createElement('a');
  link.href = '/market/listings/440/' + encodeURIComponent(name);
  const image = document.createElement('img');
  image.src = 'https://example.invalid/economy/image/example';
  image.width = image.height = 44;
  link.append(image);
  document.body.append(link);
  const fiber = { return: { memoizedProps: props } };
  Object.assign(image, { __reactFiber$test: fiber });
  return { link, fiber };
}

beforeEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, '', '/market/');
});

test.each(['/market/', '/market/activelistings', '/market/activelistings?page=2'])(
  'uses each active sell listing independently on %s', path => {
    history.replaceState(null, '', path);
    const activeListing = { listing: { listingid: '456' }, description: description('Hot Rod') };
    const a = imageLink({ activeListing });
    const b = imageLink({ activeListing: { listing: { listingid: '457' }, description: description('Team Shine') } });
    imageLink({ buyOrder: activeListing });
    imageLink({ activeListing: { description: activeListing.description } });
    imageLink({ activeListing: { ...activeListing, asset: { appid: 730 } } });
    const read = listingReader();
    expect(read().size).toBe(2);
    document.body.prepend(b.link);
    expect(read().get(a.link)?.sheen).toBe('Hot Rod');
    expect(read().get(b.link)?.sheen).toBe('Team Shine');
    a.link.href = '/market/listings/440/Different';
    expect(read().has(a.link)).toBe(false);
  });

test.each([
  ['/market/', "Strange Specialized Killstreak Hitman's Heatmaker", 'Sheen: Villainous Violet'],
  ['/market/activelistings', 'Specialized Killstreak Blutsauger Kit Fabricator', '(Sheen: Villainous Violet)'],
])('finds the active listing in a deep Steam layout on %s', (route, item, value) => {
  history.replaceState(null, '', route);
  const desc = { appid: 440, market_hash_name: item, descriptions: [{ value }] };
  const row = { activeListing: { listing: { listingid: '9007199254740993' }, description: desc } };
  const { link, fiber } = imageLink({});
  link.href = '/market/listings/440/' + encodeURIComponent(item);
  const root = { stateNode: { current: {} } };
  root.stateNode.current = root;
  let parent: object = root;
  for (let depth = 180; depth > 0; depth--) {
    const memoizedProps = depth === 18 ? row : depth === 11 ? { itemDescription: desc } : {};
    parent = { return: parent, memoizedProps };
  }
  Object.assign(fiber, { alternate: {}, return: parent });
  const read = listingReader();
  expect(read().get(link)).toEqual({ sheen: 'Villainous Violet', killstreaker: null });
  Object.assign(root, { return: fiber });
  expect(read().size).toBe(0);
});

test('recycled active row follows the committed component and drops ambiguous metadata', () => {
  const row = (id: string, sheen: string) => ({ activeListing: { listing: { listingid: id }, description: description(sheen) } });
  const a = imageLink(row('444', 'Mean Green'));
  const root = { stateNode: { current: {} }, alternate: {} };
  root.stateNode.current = root.alternate;
  Object.assign(a.fiber.return, { return: root });
  Object.assign(a.fiber, { alternate: { return: { memoizedProps: row('445', 'Hot Rod') } } });
  const read = listingReader();
  expect(read().get(a.link)?.sheen).toBe('Hot Rod');
  root.stateNode.current = {};
  expect(read().size).toBe(0);
});

test('grouped search results cannot borrow attributes from an example item', () => {
  history.replaceState(null, '', '/market/search?appid=440');
  const result = { cSellOrders: 1, asset_description: description('Manndarin') };
  imageLink({ result });
  imageLink({ result: { ...result, listingid: '112', cSellOrders: 3 } });
  const single = imageLink({ result: { ...result, listingid: '111' } });
  const read = listingReader();
  expect(read().size).toBe(1);
  expect(read().get(single.link)?.sheen).toBe('Manndarin');
  history.replaceState(null, '', '/market/search?appid=730');
  expect(read().size).toBe(0);
});

test('only a verified homepage sale can show its own effects', () => {
  const sale = { listingid: '123', appid: 440, description: description('Mean Green') };
  imageLink({ sale });
  imageLink({ sale: { ...sale, description: { ...sale.description, descriptions: [] } } });
  const read = listingReader();
  expect(read().size).toBe(1);
  history.replaceState(null, '', '/market/activelistings');
  expect(read().size).toBe(0);
});

test('active image has a working tooltip and badges clear on navigation', async () => {
  const { link } = imageLink({ activeListing: { listing: { listingid: '444' }, description: description('Hot Rod') } });
  const stop = watch();
  try {
    await new Promise(resolve => setTimeout(resolve, 70));
    expect(link.querySelectorAll('.tf2ks-group > span')).toHaveLength(2);
    link.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Sheen: Hot Rod');
    history.pushState(null, '', '/market/search?appid=730');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise(resolve => setTimeout(resolve, 70));
    expect(document.querySelector('.tf2ks-group')).toBeNull();
  } finally { stop(); }
});
