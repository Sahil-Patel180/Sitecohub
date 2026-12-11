import { describe, expect, it } from 'vitest';
import { aggregate, type RawSample } from '../src/aggregate.js';
import { clusterColors } from '../src/cluster.js';
import { fingerprint } from '../src/fingerprint.js';

const s = (kind: RawSample['kind'], color: string, weight: number, extra: Partial<RawSample> = {}): RawSample =>
  ({ kind, color, under: 'rgb(255, 255, 255)', weight, sel: 'div', button: false, link: false, ...extra });

describe('clusterColors', () => {
  it('merges near-identical colors into the heaviest one', () => {
    const m = clusterColors(new Map([['#ffffff', 100], ['#fefefe', 5], ['#0f62fe', 50]]));
    expect(m.get('#fefefe')).toBe('#ffffff');
    expect(m.get('#0f62fe')).toBe('#0f62fe');
  });
});

describe('aggregate', () => {
  const samples = [
    s('bg', 'rgb(255, 255, 255)', 8000),
    s('bg', 'rgb(254, 254, 254)', 100),
    s('bg', 'rgb(15, 98, 254)', 1000, { button: true }),
    s('text', 'rgb(22, 22, 22)', 500),
    s('text', 'rgb(255, 255, 255)', 50, { button: true }),
    s('text', 'rgb(0, 67, 206)', 40, { link: true }),
    s('border', 'rgb(224, 224, 224)', 300),
    s('svg_fill', 'rgb(36, 161, 72)', 200),
    s('bg', 'rgba(0, 0, 0, 0)', 999),
  ];
  const agg = aggregate(samples);
  const find = (role: string, hex: string) => agg.observations.find((o) => o.role === role && o.hex === hex);

  it('assigns roles', () => {
    expect(find('background', '#ffffff')).toBeTruthy();
    expect(find('button_bg', '#0f62fe')).toBeTruthy();
    expect(find('button_text', '#ffffff')).toBeTruthy();
    expect(find('link', '#0043ce')).toBeTruthy();
    expect(find('border', '#e0e0e0')).toBeTruthy();
    expect(find('icon_svg', '#24a148')).toBeTruthy();
  });
  it('clusters #fefefe into white and computes shares per role', () => {
    expect(find('background', '#fefefe')).toBeUndefined();
    expect(find('background', '#ffffff')!.share).toBe(1);
    expect(find('text', '#161616')!.share).toBe(1);
  });
  it('lists every observed color in the colors dictionary', () => {
    expect(agg.colors.map((c) => c.hex).sort()).toEqual(
      ['#0043ce', '#0f62fe', '#161616', '#24a148', '#e0e0e0', '#ffffff'].sort());
  });
  it('fingerprint ignores small weight noise but not palette changes', () => {
    const noisy = aggregate(samples.map((x) => ({ ...x, weight: x.weight * 1.01 })));
    expect(fingerprint(noisy.observations)).toBe(fingerprint(agg.observations));
    const changed = aggregate([...samples, s('bg', 'rgb(225, 29, 72)', 3000)]);
    expect(fingerprint(changed.observations)).not.toBe(fingerprint(agg.observations));
  });
});
