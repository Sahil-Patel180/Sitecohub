import { createHash } from 'node:crypto';
import type { Observation } from './aggregate.js';

/**
 * Stable palette fingerprint. Only tokens with share >= 1% count, and shares are bucketed to
 * 5 percentage points, so tiny rendering noise does not create new versions.
 * (finalize_snapshot additionally requires a new fingerprint to be seen twice before versioning.)
 */
export function fingerprint(observations: Observation[]): string {
  const parts = observations
    .filter((o) => o.share >= 0.01)
    .map((o) => `${o.role}|${o.hex}|${Math.floor(o.share * 20)}`)
    .sort();
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}
