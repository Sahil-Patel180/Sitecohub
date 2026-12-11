// Merge near-identical colors (anti-aliasing, gradient interpolation, rounding) into tokens.
import { distance } from './color.js';

export const CLUSTER_THRESHOLD = 0.02; // OKLab distance, roughly the just-noticeable difference

/**
 * Greedy clustering by weight: heaviest color becomes the token, lighter colors within the
 * threshold join it. Returns a map raw hex -> token hex.
 */
export function clusterColors(weights: Map<string, number>, threshold = CLUSTER_THRESHOLD): Map<string, string> {
  const sorted = [...weights.entries()].sort((a, b) => b[1] - a[1]).map(([hex]) => hex);
  const tokens: string[] = [];
  const mapping = new Map<string, string>();
  for (const hex of sorted) {
    let best: string | null = null;
    let bestD = Infinity;
    for (const t of tokens) {
      const d = distance(hex, t);
      if (d < threshold && d < bestD) { best = t; bestD = d; }
    }
    if (best) mapping.set(hex, best);
    else { tokens.push(hex); mapping.set(hex, hex); }
  }
  return mapping;
}
