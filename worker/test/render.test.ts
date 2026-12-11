// Renders a local fixture in real Chromium. Needs a browser:
//   npx playwright install chromium   (or set CHROMIUM_PATH)
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Renderer } from '../src/render.js';
import { aggregate } from '../src/aggregate.js';

let server: Server;
let base = '';
const renderer = new Renderer();

beforeAll(async () => {
  const html = readFileSync(new URL('./fixtures/basic.html', import.meta.url), 'utf8');
  server = createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(html); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/`;
});

afterAll(async () => {
  await renderer.close();
  server.close();
});

describe('render + aggregate on fixture', () => {
  it('extracts roles, gradients, svg, shadow DOM; skips hidden', async () => {
    const res = await renderer.render(base);
    const agg = aggregate(res.samples);
    const has = (role: string, hex: string) => agg.observations.some((o) => o.role === role && o.hex === hex);
    expect(has('background', '#ffffff')).toBe(true);
    expect(has('background', '#161616')).toBe(true);
    expect(has('button_bg', '#0f62fe')).toBe(true);
    expect(has('button_text', '#ffffff')).toBe(true);
    expect(has('link', '#0043ce')).toBe(true);
    expect(has('border', '#e0e0e0')).toBe(true);
    expect(has('gradient', '#8a3ffc')).toBe(true);
    expect(has('icon_svg', '#24a148')).toBe(true);
    expect(has('background', '#ff832b')).toBe(true);          // inside shadow root
    expect(has('background', '#f5f5f5')).toBe(true);          // rgba(0,0,0,.04) composited on white
    expect(agg.observations.some((o) => o.hex === '#ff0000')).toBe(false); // display:none
    expect(res.declared['--brand']).toBeTruthy();
  }, 60_000);
});
