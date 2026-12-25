import { readCounter, type StrangePart } from './strange-parts';

const maxLines = 512;

export const sheens = [
  'Team Shine', 'Hot Rod', 'Villainous Violet', 'Mean Green',
  'Agonizing Emerald', 'Deadly Daffodil', 'Manndarin',
] as const;
export const effects = [
  'Cerebral Discharge', 'Fire Horns', 'Flames', 'Hypno-Beam',
  'Incinerator', 'Singularity', 'Tornado',
] as const;

export type Tf2Sheen = typeof sheens[number];
export type Tf2Killstreaker = typeof effects[number];
export interface Tf2KillstreakAttributes {
  parts?: readonly StrangePart[];
  sheen: Tf2Sheen | null;
  killstreaker: Tf2Killstreaker | null;
}

function unique<T extends string>(values: Set<string>, names: readonly T[]): T | null {
  return values.size === 1 ? names.find(name => values.has(name.toLowerCase())) ?? null : null;
}

export function parseAttributes(descriptions: unknown, itemName = ''): Tf2KillstreakAttributes {
  const fabricator = /Kit Fabricator$/i.test(itemName);
  const allowParts = !fabricator && !/ Kit$|^Strange (?:Cosmetic )?Part:/i.test(itemName);
  const applied = new Set<StrangePart>();
  const colors = new Set<string>();
  const particles = new Set<string>();
  if (Array.isArray(descriptions) && descriptions.length <= maxLines) {
    for (const entry of descriptions) {
      const line = lineValue(entry)?.trim();
      if (!line) continue;
      if (allowParts) {
        const part = readCounter(line);
        if (part) {
          applied.add(part);
          continue;
        }
      }
      // Fabricator output uses one parenthesized summary after the recipe inputs.
      if (fabricator && !(line.startsWith('(') && line.endsWith(')'))) continue;
      const parts = fabricator ? line.slice(1, -1).split(',') : [line];
      if (parts.length > 2 || !parts.every(part => /^\s*(sheen|killstreaker)\s*:/i.test(part))) continue;
      for (const part of parts) {
        const colon = part.indexOf(':');
        const target = part.slice(0, colon).trim().toLowerCase() === 'sheen' ? colors : particles;
        target.add(part.slice(colon + 1).trim().toLowerCase());
      }
    }
  }
  const parts = [...applied].sort((a, b) => b.keys - a.keys);
  return { parts: parts.length ? parts : undefined, sheen: unique(colors, sheens), killstreaker: unique(particles, effects) };
}

export function hasAttributes(value: Tf2KillstreakAttributes) {
  return !!(value.sheen || value.killstreaker || value.parts?.length);
}

// Steam can reuse an array while changing its counters. Cache only the bounded
// text we parse, and let discarded descriptions fall out of the weak map.
export function attributeReader() {
  const cache = new WeakMap<unknown[], {
    name: string;
    values: (string | undefined)[];
    attributes: Tf2KillstreakAttributes;
  }>();
  return (lines: unknown[], name: string) => {
    if (lines.length > maxLines) return parseAttributes([], name);
    const cached = cache.get(lines);
    if (cached?.name === name && cached.values.length === lines.length &&
        cached.values.every((value, i) => value === lineValue(lines[i]))) return cached.attributes;
    const attributes = parseAttributes(lines, name);
    const values = Array.from(lines, lineValue);
    cache.set(lines, { name, values, attributes });
    return attributes;
  };
}

function lineValue(entry: unknown) {
  if (!entry || typeof entry !== 'object' || !('value' in entry)) return;
  const value = entry.value;
  return typeof value === 'string' && value.length <= 256 ? value : undefined;
}
