import { parseAttributes, type Tf2KillstreakAttributes } from '../tf2/attribute-parser';

// Steam renders the large preview separately from the clicked tile or offer.
// Only decorate its own artwork, never apply this description to nearby rows.
export function addItemPanels(matches: Map<HTMLElement, Tf2KillstreakAttributes>) {
  for (const title of document.querySelectorAll('h1')) {
    const separator = title.previousElementSibling;
    const artwork = separator?.previousElementSibling;
    const game = title.nextElementSibling;
    const details = game?.nextElementSibling;
    if (!(artwork instanceof HTMLElement) || separator?.getAttribute('role') !== 'separator' ||
        !game?.querySelector('a[href^="https://store.steampowered.com/app/440/"]') ||
        !details || details.childElementCount > 512) continue;

    const image = artwork.querySelector<HTMLImageElement>(':scope > img[src*="/economy/image/"]');
    const name = title.textContent.trim();
    if (!name || image?.alt.trim() !== name) continue;

    const lines = Array.from(details.children)
      .filter(line => line.tagName === 'DIV' && !line.childElementCount &&
        line.getAttribute('style')?.includes('pre-line'))
      .map(line => ({ value: line.textContent?.trim() ?? '' }));
    const attributes = parseAttributes(lines, /Kit Fabricator$/i.test(name));
    if (attributes.sheen || attributes.killstreaker) matches.set(artwork, attributes);
  }
}
