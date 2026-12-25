/// <reference types="vite/client" />

const icons = import.meta.glob<string>('./icons/*.png', { eager: true, query: '?inline', import: 'default' });

function part(id: string, name: string, unit: 'keys' | 'ref', low: number, high: number, eur: string, counter = name) {
  const midpoint = (low + high) / 2;
  const keys = unit === 'ref' ? midpoint / 79 : midpoint;
  const icon = icons[`./icons/${id}.png`];
  if (!icon) throw new Error('Missing local Strange Part icon: ' + id);
  return { id, name, counter, keys, eur, icon };
}

// Frozen backpack.tf ranges. See README for the conversion and refresh procedure.
export const strangeParts = [
  part('airborne-enemies-killed', 'Airborne Enemies Killed', 'keys', 3.6, 4, '6.65 - 7.39 EUR', 'Airborne Enemy Kills'),
  part('allied-healing-done', 'Allied Healing Done', 'keys', 1.55, 1.8, '2.86 - 3.32 EUR'),
  part('buildings-destroyed', 'Buildings Destroyed', 'keys', 2.35, 2.9, '4.34 - 5.36 EUR'),
  part('burning-enemy-kills', 'Burning Enemy Kills', 'ref', 34.11, 37.66, '0.80 - 0.88 EUR', 'Burning Player Kills'),
  part('cloaked-spies-killed', 'Cloaked Spies Killed', 'ref', 18.11, 20.77, '0.42 - 0.49 EUR'),
  part('critical-kills', 'Critical Kills', 'keys', 1, 1.25, '1.85 - 2.31 EUR'),
  part('damage-dealt', 'Damage Dealt', 'keys', 6.5, 7.35, '12.00 - 13.57 EUR'),
  part('defender-kills', 'Defender Kills', 'ref', 5.22, 5.55, '0.12 - 0.13 EUR'),
  part('demomen-killed', 'Demomen Killed', 'ref', 23.11, 27.77, '0.54 - 0.65 EUR'),
  part('domination-kills', 'Domination Kills', 'keys', 6.05, 6.5, '11.17 - 12.00 EUR', 'Dominations'),
  part('engineers-killed', 'Engineers Killed', 'ref', 11.22, 13.11, '0.26 - 0.31 EUR'),
  part('full-health-kills', 'Full Health Kills', 'ref', 6.11, 7, '0.14 - 0.16 EUR'),
  part('full-moon-kills', 'Full Moon Kills', 'ref', 3.33, 4.22, '0.08 - 0.10 EUR', 'Kills Under A Full Moon'),
  part('giant-robots-destroyed', 'Giant Robots Destroyed', 'keys', 1.25, 1.5, '2.31 - 2.77 EUR'),
  part('gib-kills', 'Gib Kills', 'keys', 1.05, 1.3, '1.94 - 2.40 EUR'),
  part('halloween-kills', 'Halloween Kills', 'ref', 3.88, 5.33, '0.09 - 0.12 EUR', 'Kills During Halloween'),
  part('headshot-kills', 'Headshot Kills', 'keys', 2.35, 2.7, '4.34 - 4.99 EUR'),
  part('heavies-killed', 'Heavies Killed', 'ref', 4.55, 5.44, '0.11 - 0.13 EUR'),
  part('kills-during-victory-time', 'Kills During Victory Time', 'ref', 4.88, 5.55, '0.11 - 0.13 EUR'),
  part('kills-while-explosive-jumping', 'Kills While Explosive Jumping', 'ref', 25, 29, '0.58 - 0.68 EUR', 'Kills While Explosive-Jumping'),
  part('kills-while-ubercharged', 'Kills While Übercharged', 'ref', 20.33, 27.66, '0.48 - 0.65 EUR', 'Kills While Invuln ÜberCharged'),
  part('kills-with-a-taunt-attack', 'Kills with a Taunt Attack', 'keys', 1.1, 1.3, '2.03 - 2.40 EUR', 'Taunt Kills'),
  part('killstreaks-ended', 'Killstreaks Ended', 'ref', 6.66, 8, '0.16 - 0.19 EUR'),
  part('long-distance-kills', 'Long-Distance Kills', 'ref', 47.55, 51.22, '1.11 - 1.20 EUR'),
  part('low-health-kills', 'Low-Health Kills', 'ref', 20, 21.77, '0.47 - 0.51 EUR', 'Kills While Low Health'),
  part('medics-killed', 'Medics Killed', 'keys', 1.1, 1.2, '2.03 - 2.22 EUR'),
  part('medics-killed-that-have-full-ubercharge', 'Medics Killed That Have Full ÜberCharge', 'ref', 18.44, 22.77, '0.43 - 0.53 EUR'),
  part('not-crit-nor-minicrit-kills', 'Not Crit nor MiniCrit Kills', 'ref', 9.11, 11.88, '0.21 - 0.28 EUR'),
  part('player-hits', 'Player Hits', 'keys', 1.8, 2.05, '3.32 - 3.79 EUR'),
  part('point-blank-kills', 'Point-Blank Kills', 'ref', 39.88, 46.33, '0.93 - 1.08 EUR', 'Point Blank Kills'),
  part('posthumous-kills', 'Posthumous Kills', 'ref', 18.77, 21.66, '0.44 - 0.51 EUR'),
  part('projectiles-reflected', 'Projectiles Reflected', 'keys', 2.2, 2.3, '4.06 - 4.25 EUR'),
  part('pyros-killed', 'Pyros Killed', 'ref', 5.33, 5.88, '0.12 - 0.14 EUR'),
  part('revenge-kills', 'Revenge Kills', 'ref', 5.44, 7, '0.13 - 0.16 EUR', 'Revenges'),
  part('robot-scouts-destroyed', 'Robot Scouts Destroyed', 'ref', 3.11, 4, '0.07 - 0.09 EUR'),
  part('robot-spies-destroyed', 'Robot Spies Destroyed', 'ref', 3.66, 4.55, '0.09 - 0.11 EUR'),
  part('robots-destroyed', 'Robots Destroyed', 'keys', 6.3, 7.15, '11.63 - 13.20 EUR'),
  part('robots-destroyed-during-halloween', 'Robots Destroyed During Halloween', 'ref', 3.77, 4.33, '0.09 - 0.10 EUR', 'Robots Killed During Halloween'),
  part('sappers-destroyed', 'Sappers Destroyed', 'keys', 0.95, 1.1, '1.75 - 2.03 EUR', 'Sappers Removed'),
  part('scouts-killed', 'Scouts Killed', 'keys', 1, 1.2, '1.85 - 2.22 EUR'),
  part('snipers-killed', 'Snipers Killed', 'keys', 1.45, 1.75, '2.68 - 3.23 EUR'),
  part('soldiers-killed', 'Soldiers Killed', 'ref', 20.55, 24.55, '0.48 - 0.57 EUR'),
  part('spies-killed', 'Spies Killed', 'keys', 2, 2.55, '3.69 - 4.71 EUR'),
  part('tanks-destroyed', 'Tanks Destroyed', 'ref', 18.88, 29.33, '0.44 - 0.69 EUR'),
  part('taunting-player-kills', 'Taunting Player Kills', 'ref', 2.66, 3.33, '0.06 - 0.08 EUR'),
  part('teammates-extinguished', 'Teammates Extinguished', 'keys', 2.45, 2.6, '4.52 - 4.80 EUR'),
  part('underwater-kills', 'Underwater Kills', 'ref', 3.11, 4.22, '0.07 - 0.10 EUR', 'Submerged Enemy Kills'),
  part('unusual-wearing-player-kills', 'Unusual-Wearing Player Kills', 'ref', 17.77, 20.22, '0.42 - 0.47 EUR'),
];

export type StrangePart = typeof strangeParts[number];
const counters = new Map<string, StrangePart>();
for (const item of strangeParts) {
  counters.set(item.name.toLowerCase(), item);
  counters.set(item.counter.toLowerCase(), item);
}

export function readCounter(line: string) {
  // TF2 uses both parenthesized and indented secondary counters.
  const text = line.startsWith('(') && line.endsWith(')') ? line.slice(1, -1) : line;
  const match = /^([^:]+):\s*(?:\d+|\d{1,3}(?:,\d{3})+)$/.exec(text);
  return match?.[1] && counters.get(match[1].toLowerCase());
}
