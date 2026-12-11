import { describe, expect, it } from 'vitest';
import { normalize, colorInfo, distance, familyOf } from '../src/color.js';

describe('normalize', () => {
  it('canonicalizes hex forms', () => {
    expect(normalize('#FFF')).toBe('#ffffff');
    expect(normalize('#FFFFFF')).toBe('#ffffff');
    expect(normalize('rgb(15, 98, 254)')).toBe('#0f62fe');
    expect(normalize('hsl(0 0% 100%)')).toBe('#ffffff');
  });
  it('drops transparent and non-colors', () => {
    expect(normalize('rgba(0, 0, 0, 0)')).toBeNull();
    expect(normalize('transparent')).toBeNull();
    expect(normalize('none')).toBeNull();
    expect(normalize('url(#grad)')).toBeNull();
  });
  it('composites semi-transparent colors over the background beneath', () => {
    expect(normalize('rgba(0, 0, 0, 0.5)', 'rgb(255, 255, 255)')).toBe('#808080');
    expect(normalize('rgba(0, 0, 0, 0.04)', 'rgb(255, 255, 255)')).toBe('#f5f5f5');
  });
  it('parses modern color functions', () => {
    expect(normalize('oklch(0.6 0.2 260)')).toMatch(/^#[0-9a-f]{6}$/);
    expect(normalize('color(srgb 1 0 0)')).toBe('#ff0000');
  });
});

describe('families and distance', () => {
  it('names families from OKLCH', () => {
    expect(colorInfo('#ffffff').family).toBe('neutral-light');
    expect(colorInfo('#161616').family).toBe('neutral-dark');
    expect(colorInfo('#0f62fe').family).toBe('blue');
    expect(colorInfo('#e11d48').family).toBe('red');
    expect(colorInfo('#24a148').family).toBe('green');
    expect(familyOf(0.4, 0.08, 50)).toBe('brown');
  });
  it('measures perceptual distance', () => {
    expect(distance('#ffffff', '#fefefe')).toBeLessThan(0.01);
    expect(distance('#0f62fe', '#0b55e0')).toBeGreaterThan(0.02);
    expect(distance('#0f62fe', '#0b55e0')).toBeLessThan(0.1);
  });
});
