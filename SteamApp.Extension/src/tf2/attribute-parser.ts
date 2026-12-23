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
  sheen: Tf2Sheen | null;
  killstreaker: Tf2Killstreaker | null;
}

function unique<T extends string>(values: Set<string>, names: readonly T[]): T | null {
  return values.size === 1 ? names.find(name => values.has(name.toLowerCase())) ?? null : null;
}

export function parseAttributes(descriptions: unknown, fabricator = false): Tf2KillstreakAttributes {
  const colors = new Set<string>();
  const particles = new Set<string>();
  if (Array.isArray(descriptions) && descriptions.length <= 512) {
    for (const entry of descriptions) {
      if (typeof entry?.value !== 'string' || entry.value.length > 256) continue;
      const line: string = entry.value.trim();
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
  return { sheen: unique(colors, sheens), killstreaker: unique(particles, effects) };
}
