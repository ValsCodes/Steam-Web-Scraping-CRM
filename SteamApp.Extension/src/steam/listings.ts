import { attributeReader, hasAttributes, type Tf2KillstreakAttributes } from '../tf2/attribute-parser';

interface Offer {
  listingid?: unknown;
  appid?: unknown;
  asset?: { appid?: unknown; assetid?: unknown; id?: unknown };
  description?: { appid?: unknown; classid?: unknown; market_hash_name?: unknown; descriptions?: unknown };
}

interface Fiber {
  memoizedProps?: {
    appid?: unknown;
    description?: Offer['description'];
    order?: { listingid?: unknown; appid?: unknown; classid?: unknown; assetid?: unknown };
    listing?: Offer;
    activeListing?: Offer & { listing?: { listingid?: unknown } };
    sale?: Offer;
    result?: { cSellOrders?: unknown; listingid?: unknown; asset_description?: Offer['description'] };
  };
  return?: Fiber;
  alternate?: Fiber;
  stateNode?: { current?: Fiber };
}

type Surface = 'item' | 'home' | 'active' | 'search';

function surface(): Surface | undefined {
  if (location.origin !== 'https://steamcommunity.com') return;
  const path = location.pathname.replace(/\/$/, '');
  if (path === '/market') return 'home';
  if (path === '/market/activelistings') return 'active';
  if (path === '/market/search') {
    const apps = new URLSearchParams(location.search).getAll('appid');
    if (!apps.length || apps.every(app => app === '440')) return 'search';
  }
  if (path.startsWith('/market/listings/440/')) return 'item';
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
}

function listingId(value: unknown): string | undefined {
  if (typeof value === 'bigint' || Number.isSafeInteger(value)) value = String(value);
  return validId(value) ? value : undefined;
}

// A reused DOM element can point to React's previous tree. On overview pages
// there is no detail ID in the link to disambiguate these two versions.
function currentFiber(image: Element): Fiber | undefined {
  const key = Object.keys(image).find(k => k.startsWith('__reactFiber$'));
  if (!key) return;
  const fiber = (image as unknown as Record<string, Fiber>)[key];
  if (!fiber?.alternate) return fiber;
  // Steam's nested Market layouts can exceed 128 ancestors. Follow the
  // actual tree to its root, rejecting cycles instead of guessing a depth.
  const seen = new Set<Fiber>();
  let root = fiber;
  while (root.return) {
    if (seen.has(root)) return;
    seen.add(root);
    root = root.return;
  }
  const current = root.stateNode?.current;
  if (current === root) return fiber;
  if (current && current === root.alternate) return fiber.alternate;
}

function readOffer(image: Element, page: Surface, detail: string | null): Offer | undefined {
  let fiber = currentFiber(image);
  for (let depth = 0; fiber && depth < 40; depth++, fiber = fiber.return) {
    const props = fiber.memoizedProps;
    if (!props) continue;
    if (props.listing?.listingid) {
      const offer = props.listing;
      const asset = offer.asset;
      if ((detail && offer.listingid !== detail) || !validId(asset?.assetid ?? asset?.id) ||
          String(asset?.appid) !== '440') return;
      return offer;
    }
    if (page === 'item' || detail) continue;
    if ((page === 'active' || page === 'home') && props.activeListing) {
      const row = props.activeListing;
      return { listingid: listingId(row.listing?.listingid), description: row.description, asset: row.asset };
    }
    if (page === 'home' && props.sale) return props.sale;
    if (props.result) {
      // Group descriptions can refer to an arbitrary example of the item.
      const result = props.result;
      if (result.cSellOrders !== 1 || !validId(result.listingid)) return;
      return { listingid: result.listingid, description: result.asset_description };
    }
  }
}

// "Selling - My Listings" has no detail links. The thumbnail component
// receives a class description and its enclosing sell row owns the order.
function sellDescription(image: Element) {
  let fiber = currentFiber(image);
  let desc: Offer['description'];
  for (let depth = 0; fiber && depth < 40; depth++, fiber = fiber.return) {
    const props = fiber.memoizedProps;
    if (!props) continue;
    if (!desc && props.description && String(props.appid) === '440') desc = props.description;
    const order = props.order;
    if (!order) continue;
    if (!desc || String(desc.appid) !== '440' || String(order.appid) !== '440' ||
        !listingId(order.listingid) || !listingId(order.assetid) ||
        !listingId(order.classid) || listingId(order.classid) !== listingId(desc.classid)) return;
    return desc;
  }
}

function addSellRows(matches: Map<HTMLElement, Tf2KillstreakAttributes>, read: ReturnType<typeof attributeReader>) {
  const path = location.pathname.match(/^\/market\/listings\/440\/([^/]+)\/?$/);
  if (!path?.[1]) return;
  for (const image of document.querySelectorAll('img[alt=""][src*="/economy/image/"]')) {
    const host = image.parentElement;
    if (!host || image.closest('a[href]') || !image.nextElementSibling?.matches('div:has(> span)')) continue;
    try {
      const desc = sellDescription(image);
      const name = decodeURIComponent(path[1]);
      if (desc?.market_hash_name !== name || !Array.isArray(desc.descriptions)) continue;
      const attributes = read(desc.descriptions, name);
      if (hasAttributes(attributes)) matches.set(host, attributes);
    } catch {
      // Ignore unavailable row metadata during Steam navigation.
    }
  }
}

export function listingReader() {
  const readAttributes = attributeReader();
  return () => {
    const matches = new Map<HTMLElement, Tf2KillstreakAttributes>();
    const page = surface();
    if (!page) return matches;
    if (page === 'item') addSellRows(matches, readAttributes);
    const selector = page === 'item' ? 'a[href*="detail="]' : 'a[href*="/market/listings/440/"]';
    for (const link of document.querySelectorAll<HTMLAnchorElement>(selector)) {
      try {
        const url = new URL(link.href);
        const path = url.pathname.match(/^\/market\/listings\/440\/([^/]+)\/?$/);
        if (url.origin !== location.origin || !path?.[1]) continue;
        const name = decodeURIComponent(path[1]);
        const ids = url.searchParams.getAll('detail');
        if (ids.length > 1 || (ids.length && !validId(ids[0]))) continue;
        if (page === 'item' && (!ids.length || url.pathname !== location.pathname)) continue;
        const image = link.querySelector<HTMLElement>('[style*="economy/image"],img[src*="economy/image"]');
        if (!image) continue;
        const offer = readOffer(image, page, ids[0] ?? null);
        const desc = offer?.description;
        if (!validId(offer?.listingid) || String(desc?.appid) !== '440' ||
            (offer.appid != null && String(offer.appid) !== '440') ||
            (offer.asset?.appid != null && String(offer.asset.appid) !== '440') ||
            desc?.market_hash_name !== name || !Array.isArray(desc.descriptions)) continue;
        const host = image instanceof HTMLImageElement ? image.parentElement : image;
        if (!host) continue;
        const attributes = readAttributes(desc.descriptions, name);
        if (hasAttributes(attributes)) matches.set(host, attributes);
      } catch {
        // A malformed link or unavailable Steam component must not affect other rows.
      }
    }
    return matches;
  };
}
