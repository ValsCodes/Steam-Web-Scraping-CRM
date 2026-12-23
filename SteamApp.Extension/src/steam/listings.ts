import { parseAttributes, type Tf2KillstreakAttributes } from '../tf2/attribute-parser';

interface Offer {
  listingid?: unknown;
  appid?: unknown;
  asset?: { appid?: unknown; assetid?: unknown; id?: unknown };
  description?: { appid?: unknown; market_hash_name?: unknown; descriptions?: unknown };
}

interface Fiber {
  memoizedProps?: {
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

type Cached = { source: unknown; attributes: Tf2KillstreakAttributes };

export function listingReader() {
  let cache = new Map<string, Cached>();
  return () => {
    const next = new Map<string, Cached>();
    const matches = new Map<HTMLElement, Tf2KillstreakAttributes>();
    const page = surface();
    if (!page) {
      cache.clear();
      return matches;
    }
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
        const key = offer.listingid + '/' + name;
        let parsed = cache.get(key);
        if (!parsed || parsed.source !== desc.descriptions) {
          parsed = { source: desc.descriptions, attributes: parseAttributes(desc.descriptions, /Kit Fabricator$/i.test(name)) };
        }
        next.set(key, parsed);
        if (parsed.attributes.sheen || parsed.attributes.killstreaker) matches.set(host, parsed.attributes);
      } catch {
        // A malformed link or unavailable Steam component must not affect other rows.
      }
    }
    cache = next;
    return matches;
  };
}
