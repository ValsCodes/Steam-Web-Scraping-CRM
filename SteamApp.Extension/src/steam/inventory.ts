import { parseAttributes, type Tf2KillstreakAttributes } from '../tf2/attribute-parser';

interface InventoryTile extends HTMLElement {
  rgItem?: {
    appid?: unknown;
    contextid?: unknown;
    assetid?: unknown;
    description?: { appid?: unknown; market_hash_name?: unknown; descriptions?: unknown };
  };
}

export function isInventoryPage() {
  return location.origin === 'https://steamcommunity.com' &&
    /^\/(?:id\/[^/]+|profiles\/\d+)\/inventory\/?$/.test(location.pathname);
}

export function inventoryReader() {
  const cache = new WeakMap<unknown[], Tf2KillstreakAttributes>();
  return () => {
    const matches = new Map<HTMLElement, Tf2KillstreakAttributes>();
    if (!isInventoryPage()) return matches;
    for (const tile of document.querySelectorAll<InventoryTile>('.item.app440.context2[id^="440_2_"]')) {
      const item = tile.rgItem;
      const desc = item?.description;
      const id = item?.assetid;
      if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) || tile.id !== '440_2_' + id ||
          String(item?.appid) !== '440' || String(item?.contextid) !== '2' ||
          String(desc?.appid) !== '440' || !Array.isArray(desc?.descriptions) ||
          tile.querySelector(':scope > a.inventory_item_link')?.getAttribute('href') !== '#' + tile.id) continue;

      const lines = desc.descriptions;
      let attributes = cache.get(lines);
      if (!attributes) {
        const recipe = typeof desc.market_hash_name === 'string' && /Kit Fabricator$/i.test(desc.market_hash_name);
        attributes = parseAttributes(lines, recipe);
        cache.set(lines, attributes);
      }
      if (attributes.sheen || attributes.killstreaker) matches.set(tile, attributes);
    }
    return matches;
  };
}
