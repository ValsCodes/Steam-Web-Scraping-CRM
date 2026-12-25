import { listingReader } from './listings';
import { inventoryReader, isInventoryPage } from './inventory';
import { addItemPanels } from './item-panel';
import { badges } from '../ui/attribute-badges';
import type { Tf2KillstreakAttributes } from '../tf2/attribute-parser';

export function watch() {
  const inventory = isInventoryPage();
  const read = inventory ? inventoryReader() : listingReader();
  const mounted = new Map<HTMLElement, {
    group: HTMLElement;
    value: Tf2KillstreakAttributes;
    anchored: boolean;
    thumbnail?: HTMLElement;
  }>();
  const tip = document.createElement('span');
  tip.className = 'tf2ks-tip';
  tip.setAttribute('role', 'tooltip');
  let frame = 0;

  // Steam arms its delayed preview on both mouseenter and the first mousemove.
  // The name has a separate trigger. Leave pointermove, mouseleave and clicks alone.
  function suppressPreview(event: MouseEvent) {
    if (/^\/market\/?$/.test(location.pathname)) event.stopImmediatePropagation();
  }

  function remove(host: HTMLElement) {
    const previous = mounted.get(host);
    previous?.thumbnail?.removeEventListener('mouseenter', suppressPreview, true);
    previous?.thumbnail?.removeEventListener('mousemove', suppressPreview, true);
    previous?.group.remove();
    if (previous?.anchored) host.classList.remove('tf2ks-anchor');
    mounted.delete(host);
    tip.remove();
  }

  function update() {
    frame = 0;
    const matches = read();
    addItemPanels(matches);
    for (const [host, old] of mounted) {
      const current = matches.get(host);
      if (!current || old.value.sheen !== current.sheen || old.value.killstreaker !== current.killstreaker ||
          old.value.parts?.length !== current.parts?.length ||
          old.value.parts?.some((part, index) => part !== current.parts?.[index]) ||
          old.group.parentElement !== host) remove(host);
    }
    for (const [host, value] of matches) {
      if (mounted.has(host)) continue;
      const group = badges(value);
      const anchored = getComputedStyle(host).position === 'static';
      if (anchored) host.classList.add('tf2ks-anchor');
      host.append(group);
      const thumbnail = host instanceof HTMLAnchorElement && host.parentElement?.matches('[style*="--aspect-ratio"]')
        ? host.parentElement : undefined;
      thumbnail?.addEventListener('mouseenter', suppressPreview, true);
      thumbnail?.addEventListener('mousemove', suppressPreview, true);
      mounted.set(host, { group, value, anchored, thumbnail });
    }
  }

  // Keep the entire overlay click-through, including while its tooltip is open.
  function hover(event: PointerEvent) {
    const node = event.target;
    if (node instanceof Element) {
      // Steam can place a transparent click target over the artwork.
      const host = inventory
        ? node.closest<HTMLElement>('.item.app440.context2')
        : node.closest('a[href]')?.querySelector('.tf2ks-group')?.parentElement;
      // The zoom control can put an SVG path several levels below the artwork.
      let entry = host && mounted.get(host);
      for (let parent: Element | null = node; parent && !entry; parent = parent.parentElement) {
        if (parent instanceof HTMLElement) entry = mounted.get(parent);
      }
      if (entry) for (const icon of entry.group.querySelectorAll('[aria-label]')) {
        const box = icon.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right ||
            event.clientY < box.top || event.clientY > box.bottom) continue;
        const label = icon.getAttribute('aria-label');
        if (tip.textContent !== label) tip.textContent = label;
        const layer = entry.group.closest('dialog[open]') ?? document.body;
        if (tip.parentElement !== layer) layer.append(tip);
        tip.style.left = Math.max(0, Math.min(box.left, innerWidth - tip.offsetWidth)) + 'px';
        tip.style.top = (box.top > tip.offsetHeight + 6 ? box.top - tip.offsetHeight - 5 : box.bottom + 5) + 'px';
        return;
      }
    }
    tip.remove();
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  const observer = new MutationObserver(records => {
    if (records.some(r => r.type === 'characterData' || r.attributeName === 'alt' ||
        r.attributeName === 'href' || r.attributeName === 'src')) {
      schedule();
      return;
    }
    if (inventory) {
      if (records.some(r => r.type === 'childList' || (r.target instanceof HTMLElement &&
          (mounted.has(r.target) || r.target.closest('.item.app440'))))) schedule();
      return;
    }
    if (records.some(r => r.target !== tip && !tip.contains(r.target) &&
        (r.type === 'childList' || (r.target instanceof Element && r.target.closest('a[href]'))))) schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true,
    attributeFilter: inventory ? ['href', 'src', 'alt', 'id', 'class'] : ['href', 'src', 'alt', 'style'] });
  const events = new AbortController();
  const options = { signal: events.signal, capture: true };
  document.addEventListener('pointermove', hover, options);
  document.addEventListener('scroll', () => tip.remove(), options);
  document.addEventListener('pointerleave', () => tip.remove(), { signal: events.signal });
  window.addEventListener('popstate', schedule, options);
  window.addEventListener('pageshow', schedule, options);
  schedule();
  // Server-rendered cards can precede React hydration without a DOM change.
  const retries = [300, 1200, 3500, 9000].map(ms => window.setTimeout(schedule, ms));
  return () => {
    events.abort();
    observer.disconnect();
    retries.forEach(id => window.clearTimeout(id));
    cancelAnimationFrame(frame);
    for (const host of mounted.keys()) remove(host);
  };
}
