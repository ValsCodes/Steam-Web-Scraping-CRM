import type { Tf2KillstreakAttributes, Tf2Sheen, Tf2Killstreaker } from '../tf2/attribute-parser';

const colors: Record<Tf2Sheen, string> = {
  'Team Shine': 'linear-gradient(110deg,#ff5252 50%,#58aeff 50%)',
  'Hot Rod': '#ff54bb', 'Villainous Violet': '#ae72ff', 'Mean Green': '#94ef3e',
  'Agonizing Emerald': '#00dbad', 'Deadly Daffodil': '#ffdc39', Manndarin: '#ff8b23',
};

// Original 16-unit silhouettes, bundled locally.
const paths: Record<Tf2Killstreaker, string> = {
  'Cerebral Discharge': 'M9 1 3 9h4l-1 6 7-9H9z',
  'Fire Horns': 'M1 1Q0 11 7 14L6 8Q3 7 1 1M15 1Q16 11 9 14L10 8Q13 7 15 1',
  Flames: 'M8 1C9 6 3 6 5 10Q3 9 3 6C-1 16 13 19 14 10Q14 7 11 5L11 9Q12 4 8 1',
  'Hypno-Beam': 'M8 8c0-3 4-2 4 1 0 5-9 5-9-1 0-8 12-8 12 0q0 7-7 7',
  Incinerator: 'M2 14 4 6 6 11 8 1 10 11 12 6 14 14z',
  Singularity: 'M1 8Q8-2 15 8Q8 18 1 8M5 8a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  Tornado: 'M1 2h14l-2 3H3zM4 7h8l-2 3H6zM7 12h3l-3 3z',
};

export function badges({ sheen, killstreaker, parts }: Tf2KillstreakAttributes): HTMLSpanElement {
  const group = document.createElement('span');
  group.className = 'tf2ks-group';
  if (sheen) {
    const dot = document.createElement('span');
    dot.style.background = colors[sheen];
    dot.setAttribute('aria-label', 'Sheen: ' + sheen);
    group.append(dot);
  }
  if (killstreaker) {
    const icon = document.createElement('span');
    icon.setAttribute('aria-label', 'Killstreaker: ' + killstreaker);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', paths[killstreaker]);
    path.setAttribute('fill-rule', 'evenodd');
    if (killstreaker === 'Hypno-Beam') {
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.6');
    } else path.setAttribute('fill', 'currentColor');
    svg.append(path);
    icon.append(svg);
    group.append(icon);
  }
  if (parts?.length) {
    const row = document.createElement('span');
    row.className = 'tf2ks-parts';
    for (const part of parts) {
      // Steam sizes descendant images as full inventory artwork.
      const icon = document.createElement('span');
      icon.setAttribute('role', 'img');
      icon.style.backgroundImage = 'url("' + part.icon + '")';
      icon.className = part.keys > 1 ? 'tf2ks-green' : 'tf2ks-red';
      icon.setAttribute('aria-label', part.name + ': ' + part.eur);
      row.append(icon);
    }
    group.append(row);
  }
  return group;
}
