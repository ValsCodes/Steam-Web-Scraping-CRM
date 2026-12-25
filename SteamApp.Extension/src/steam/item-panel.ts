import { hasAttributes, parseAttributes, type Tf2KillstreakAttributes } from '../tf2/attribute-parser';

const tf2Link = 'a[href^="https://store.steampowered.com/app/440/"]';
type Matches = Map<HTMLElement, Tf2KillstreakAttributes>;

function addArtwork(matches: Matches, artwork: HTMLElement, name: string, details: Element) {
  if (!name || details.childElementCount > 512) return;
  const lines = Array.from(details.children)
    .filter(line => line.tagName === 'DIV' && !line.childElementCount &&
      line.getAttribute('style')?.includes('pre-line'))
    .map(line => ({ value: line.textContent?.trim() ?? '' }));
  const attributes = parseAttributes(lines, name);
  if (hasAttributes(attributes)) matches.set(artwork, attributes);
}

// The listing header and the open offer can show the same image with
// different effects. Pair each description only with its own artwork.
function addListingPanels(matches: Matches) {
  if (!location.pathname.startsWith('/market/listings/440/')) return;
  for (const title of document.querySelectorAll('h2')) {
    const game = title.nextElementSibling;
    if (game?.querySelector('a[href="https://steamcommunity.com/market/search?appid=440"], a[href="/market/search?appid=440"]')) {
      const details = game.nextElementSibling;
      if (!details) continue;
      // The expandable description is nested inside the column beside the hero image.
      let column = title.parentElement;
      for (let depth = 0; column && depth < 6; depth++, column = column.parentElement) {
        const art = column.previousElementSibling;
        if (art instanceof HTMLElement &&
            art.querySelector(':scope > [style*="--img-url"] + img[alt=""][src*="/economy/image/"]')) {
          addArtwork(matches, art, title.textContent.trim(), details);
          break;
        }
      }
      continue;
    }

    const header = title.parentElement;
    const column = header?.parentElement;
    if (!column || !header.nextElementSibling?.querySelector(tf2Link)) continue;

    const details = column.querySelector(':scope > [role="separator"] + div:has(> div[style*="pre-line"])');
    if (!details) continue;

    const dialog = column.closest('dialog, [role="dialog"], [aria-modal="true"]');
    const container = dialog ?? column.parentElement;
    if (!container || container === document.body || container.querySelectorAll('h2').length !== 1) continue;
    const images = container.querySelectorAll<HTMLImageElement>('img[alt=""][src*="/economy/image/"]');
    const image = images[0];
    if (images.length !== 1 || !image?.parentElement || column.contains(image) || image.closest('a[href]')) continue;
    addArtwork(matches, image.parentElement, title.textContent.trim(), details);
  }
}

// Steam renders the large preview separately from the clicked tile or offer.
// Only decorate its own artwork, never apply this description to nearby rows.
export function addItemPanels(matches: Matches) {
  addListingPanels(matches);
  for (const title of document.querySelectorAll('h1')) {
    const separator = title.previousElementSibling;
    const artwork = separator?.previousElementSibling;
    const game = title.nextElementSibling;
    const details = game?.nextElementSibling;
    if (!(artwork instanceof HTMLElement) || separator?.getAttribute('role') !== 'separator' ||
        !game?.querySelector(tf2Link) || !details) continue;

    const image = artwork.querySelector<HTMLImageElement>(':scope > img[src*="/economy/image/"]');
    const name = title.textContent.trim();
    if (!name || image?.alt.trim() !== name) continue;

    addArtwork(matches, artwork, name, details);
  }
}
