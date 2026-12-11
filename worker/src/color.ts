// Color parsing, normalization, perceptual coordinates and family naming.
import { parse, converter, formatHex } from 'culori';

const toRgb = converter('rgb');
const toOklab = converter('oklab');
const toOklch = converter('oklch');

export interface Rgba { r: number; g: number; b: number; alpha: number } // 0..1 channels

export interface ColorInfo {
  hex: string;
  ok_l: number; ok_a: number; ok_b: number;
  ok_c: number; ok_h: number | null;
  family: string;
}

/** Parse any CSS color string (hex, rgb(), hsl(), oklch(), color(srgb ...), named). null if unusable. */
export function parseColor(input: string | null | undefined): Rgba | null {
  if (!input) return null;
  const s = input.trim().toLowerCase();
  if (!s || s === 'none' || s === 'transparent' || s.startsWith('url(') || s === 'currentcolor') return null;
  const c = parse(s);
  if (!c) return null;
  const rgb = toRgb(c);
  if (!rgb) return null;
  const clamp = (v: number | undefined) => Math.min(1, Math.max(0, Number.isFinite(v) ? (v as number) : 0));
  return { r: clamp(rgb.r), g: clamp(rgb.g), b: clamp(rgb.b), alpha: rgb.alpha === undefined ? 1 : clamp(rgb.alpha) };
}

/** Alpha-composite fg over an opaque bg. */
export function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.alpha;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    alpha: 1,
  };
}

export function toHex(c: Rgba): string {
  return formatHex({ mode: 'rgb', r: c.r, g: c.g, b: c.b });
}

/**
 * Canonical visible hex: drops fully transparent, composites semi-transparent colors over `under`
 * (the effective background beneath the element, white if unknown).
 */
export function normalize(color: string | null | undefined, under?: string | null): string | null {
  const fg = parseColor(color);
  if (!fg || fg.alpha < 0.02) return null;
  if (fg.alpha >= 0.999) return toHex(fg);
  const bg = parseColor(under);
  const base = bg && bg.alpha > 0.98 ? bg : { r: 1, g: 1, b: 1, alpha: 1 };
  return toHex(composite(fg, base));
}

export function familyOf(l: number, c: number, h: number | null): string {
  if (c < 0.03 || h === null) {
    if (l >= 0.85) return 'neutral-light';
    if (l <= 0.35) return 'neutral-dark';
    return 'neutral-mid';
  }
  const hue = ((h % 360) + 360) % 360;
  let name: string;
  if (hue >= 345 || hue < 40) name = 'red';
  else if (hue < 75) name = 'orange';
  else if (hue < 115) name = 'yellow';
  else if (hue < 165) name = 'green';
  else if (hue < 200) name = 'teal';
  else if (hue < 235) name = 'cyan';
  else if (hue < 275) name = 'blue';
  else if (hue < 310) name = 'purple';
  else name = 'pink';
  if ((name === 'orange' || name === 'red' || name === 'yellow') && l < 0.5 && c < 0.12) return 'brown';
  return name;
}

const infoCache = new Map<string, ColorInfo>();

export function colorInfo(hex: string): ColorInfo {
  const cached = infoCache.get(hex);
  if (cached) return cached;
  const lab = toOklab(hex)!;
  const lch = toOklch(hex)!;
  const ok_c = lch.c ?? 0;
  const ok_h = ok_c < 1e-4 || lch.h === undefined || Number.isNaN(lch.h) ? null : lch.h;
  const info: ColorInfo = {
    hex,
    ok_l: round(lab.l), ok_a: round(lab.a), ok_b: round(lab.b),
    ok_c: round(ok_c), ok_h: ok_h === null ? null : round(ok_h, 2),
    family: familyOf(lab.l, ok_c, ok_h),
  };
  infoCache.set(hex, info);
  return info;
}

/** Euclidean distance in OKLab (same formula as SQL color_distance). */
export function distance(a: string, b: string): number {
  const x = colorInfo(a), y = colorInfo(b);
  return Math.hypot(x.ok_l - y.ok_l, x.ok_a - y.ok_a, x.ok_b - y.ok_b);
}

function round(v: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
