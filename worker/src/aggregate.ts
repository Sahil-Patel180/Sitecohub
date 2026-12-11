// Raw in-page samples -> normalized, clustered, role-tagged observations.
import { normalize, colorInfo, type ColorInfo } from './color.js';
import { clusterColors } from './cluster.js';

export type SampleKind =
  | 'bg' | 'text' | 'border' | 'outline' | 'shadow' | 'gradient' | 'svg_fill' | 'svg_stroke';

/** One color reading produced by inpage/collect.js */
export interface RawSample {
  kind: SampleKind;
  color: string;        // computed CSS color string
  under: string | null; // effective background beneath the element (for alpha compositing)
  weight: number;       // px^2 (already includes above-the-fold boost)
  sel: string;          // short selector for drill-down
  button: boolean;
  link: boolean;
}

export type Role =
  | 'background' | 'text' | 'border' | 'button_bg' | 'button_text' | 'link'
  | 'icon_svg' | 'gradient' | 'shadow' | 'outline';

export interface Observation {
  role: Role;
  hex: string;
  share: number;          // of this role's total weight
  weight: number;
  element_count: number;
  sample_selectors: string[];
}

export interface Aggregated {
  observations: Observation[];
  colors: ColorInfo[];
  totalWeight: number;
}

export const MIN_SHARE = 0.005;
export const MAX_PER_ROLE = 40;

export function roleOf(s: RawSample): Role {
  switch (s.kind) {
    case 'bg': return s.button ? 'button_bg' : 'background';
    case 'text': return s.button ? 'button_text' : s.link ? 'link' : 'text';
    case 'border': return 'border';
    case 'outline': return 'outline';
    case 'shadow': return 'shadow';
    case 'gradient': return 'gradient';
    case 'svg_fill':
    case 'svg_stroke': return 'icon_svg';
  }
}

interface Acc { weight: number; count: number; selectors: Set<string> }

export function aggregate(samples: RawSample[]): Aggregated {
  // 1. normalize every reading to a visible hex
  const normalized: { role: Role; hex: string; weight: number; sel: string }[] = [];
  const totalsByHex = new Map<string, number>();
  for (const s of samples) {
    if (!(s.weight > 0)) continue;
    const hex = normalize(s.color, s.under);
    if (!hex) continue;
    normalized.push({ role: roleOf(s), hex, weight: s.weight, sel: s.sel });
    totalsByHex.set(hex, (totalsByHex.get(hex) ?? 0) + s.weight);
  }

  // 2. cluster across roles so one token keeps one hex everywhere on the page
  const tokenOf = clusterColors(totalsByHex);

  // 3. accumulate per role x token
  const byRole = new Map<Role, Map<string, Acc>>();
  for (const n of normalized) {
    const token = tokenOf.get(n.hex)!;
    let roleMap = byRole.get(n.role);
    if (!roleMap) { roleMap = new Map(); byRole.set(n.role, roleMap); }
    let acc = roleMap.get(token);
    if (!acc) { acc = { weight: 0, count: 0, selectors: new Set() }; roleMap.set(token, acc); }
    acc.weight += n.weight;
    acc.count += 1;
    if (acc.selectors.size < 3 && n.sel) acc.selectors.add(n.sel);
  }

  // 4. shares, thresholds, caps
  const observations: Observation[] = [];
  let totalWeight = 0;
  for (const [role, roleMap] of byRole) {
    const roleTotal = [...roleMap.values()].reduce((sum, a) => sum + a.weight, 0);
    if (roleTotal <= 0) continue;
    const ranked = [...roleMap.entries()]
      .map(([hex, a]) => ({ hex, a, share: a.weight / roleTotal }))
      .filter((x) => x.share >= MIN_SHARE)
      .sort((x, y) => y.share - x.share)
      .slice(0, MAX_PER_ROLE);
    for (const { hex, a, share } of ranked) {
      totalWeight += a.weight;
      observations.push({
        role, hex,
        share: Math.round(share * 10_000) / 10_000,
        weight: Math.round(a.weight),
        element_count: a.count,
        sample_selectors: [...a.selectors],
      });
    }
  }

  const colors = [...new Set(observations.map((o) => o.hex))].map(colorInfo);
  return { observations, colors, totalWeight: Math.round(totalWeight) };
}
