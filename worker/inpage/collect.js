// Runs inside the page via page.evaluate(). Plain JS on purpose: no build step, no helpers injected.
// Returns { samples, framework, declared, elementCount, truncated }.
(() => {
  const MAX_ELEMENTS = 8000;
  const vh = window.innerHeight;
  const scrollY = window.scrollY;
  const samples = [];
  let elementCount = 0;
  let truncated = false;

  const isTransparent = (c) =>
    !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)' || /,\s*0\)$/.test(c) || /\/\s*0\)$/.test(c);

  // element -> { color, owner } of the background that is visible behind it
  const bgCache = new WeakMap();
  const bgSampleOf = new WeakMap(); // element that paints a background -> its sample

  function parentOf(el) {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode && el.getRootNode();
    return root && root.host ? root.host : null;
  }

  function effectiveBg(el) {
    if (!el) return { color: 'rgb(255, 255, 255)', owner: null };
    if (bgCache.has(el)) return bgCache.get(el);
    const c = getComputedStyle(el).backgroundColor;
    const res = isTransparent(c) ? effectiveBg(parentOf(el)) : { color: c, owner: el };
    bgCache.set(el, res);
    return res;
  }

  function selectorOf(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) return `${s}#${el.id}`.slice(0, 80);
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return (cls ? `${s}.${cls}` : s).slice(0, 80);
  }

  function isButton(el, style) {
    const tag = el.tagName;
    if (tag === 'BUTTON') return true;
    if (el.getAttribute('role') === 'button') return true;
    if (tag === 'INPUT' && /^(submit|button|reset)$/i.test(el.type)) return true;
    if (tag === 'A' && !isTransparent(style.backgroundColor)) return true;
    return false;
  }

  function closestButtonOrLink(el) {
    let n = el, depth = 0;
    let link = false;
    while (n && n.nodeType === 1 && depth < 6) {
      const st = getComputedStyle(n);
      if (isButton(n, st)) return { button: true, link: false };
      if (n.tagName === 'A') link = true;
      n = parentOf(n); depth++;
    }
    return { button: false, link };
  }

  function textArea(el) {
    let area = 0;
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.textContent.trim().length > 0) {
        const r = document.createRange();
        r.selectNodeContents(node);
        for (const rect of r.getClientRects()) area += rect.width * rect.height;
      }
    }
    return area;
  }

  const COLOR_FN = /(rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|lab\([^)]*\)|lch\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b)/gi;
  const SVG_SHAPES = new Set(['path', 'circle', 'rect', 'polygon', 'ellipse', 'line', 'polyline', 'text', 'use']);

  function push(kind, color, under, weight, el, ctx) {
    if (!color || isTransparent(color) || !(weight > 0)) return null;
    const s = { kind, color, under, weight, sel: selectorOf(el), button: ctx.button, link: ctx.link };
    samples.push(s);
    return s;
  }

  function visit(el) {
    if (elementCount >= MAX_ELEMENTS) { truncated = true; return; }
    elementCount++;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return;

    const rect = el.getBoundingClientRect();
    const area = Math.max(0, rect.width) * Math.max(0, rect.height);
    const fold = rect.top + scrollY < vh ? 1.5 : 1;
    const isSvg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    const ctx = isSvg ? { button: false, link: false } : closestButtonOrLink(el);

    if (area > 0) {
      const parentBg = effectiveBg(parentOf(el));
      // background: only when it differs from what is already behind it
      const bg = style.backgroundColor;
      if (!isTransparent(bg) && bg !== parentBg.color) {
        const s = push('bg', bg, parentBg.color, area * fold, el, ctx);
        if (s) {
          bgSampleOf.set(el, s);
          // the parent background is covered here: subtract this area from it
          const ownerSample = parentBg.owner && bgSampleOf.get(parentBg.owner);
          if (ownerSample) ownerSample.weight = Math.max(0, ownerSample.weight - area * fold);
        }
      }
      const under = effectiveBg(el).color;

      // text
      if (!isSvg) {
        const ta = textArea(el);
        if (ta > 0) push('text', style.color, under, ta * fold, el, ctx);
      }

      // borders (per side, only when drawn)
      const sides = [['Top', rect.width], ['Right', rect.height], ['Bottom', rect.width], ['Left', rect.height]];
      for (const [side, len] of sides) {
        const w = parseFloat(style[`border${side}Width`]);
        if (w > 0 && style[`border${side}Style`] !== 'none') {
          push('border', style[`border${side}Color`], under, len * w * fold, el, ctx);
        }
      }

      // outline (focus rings etc.)
      const ow = parseFloat(style.outlineWidth);
      if (ow > 0 && style.outlineStyle !== 'none') {
        push('outline', style.outlineColor, under, 2 * (rect.width + rect.height) * ow, el, ctx);
      }

      // shadows
      for (const prop of ['boxShadow', 'textShadow']) {
        const v = style[prop];
        if (v && v !== 'none') {
          for (const c of v.match(COLOR_FN) || []) push('shadow', c, under, area * 0.05 * fold, el, ctx);
        }
      }

      // gradients
      const bi = style.backgroundImage;
      if (bi && bi.includes('gradient')) {
        const stops = bi.match(COLOR_FN) || [];
        for (const c of stops) push('gradient', c, parentBg.color, (area * fold) / stops.length, el, ctx);
      }

      // SVG
      if (isSvg && SVG_SHAPES.has(el.tagName.toLowerCase())) {
        if (style.fill && style.fill !== 'none' && !style.fill.startsWith('url(')) {
          push('svg_fill', style.fill, under, area * fold, el, ctx);
        }
        const sw = parseFloat(style.strokeWidth);
        if (style.stroke && style.stroke !== 'none' && sw > 0 && !style.stroke.startsWith('url(')) {
          push('svg_stroke', style.stroke, under, 2 * (rect.width + rect.height) * sw * fold, el, ctx);
        }
      }

      // pseudo-elements (decorative bars, badges, icons)
      for (const pseudo of ['::before', '::after']) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content && ps.content !== 'none' && ps.display !== 'none') {
          const w = parseFloat(ps.width) || 0, h = parseFloat(ps.height) || 0;
          const parea = Math.min(area, w * h || 400);
          if (!isTransparent(ps.backgroundColor)) push('bg', ps.backgroundColor, under, parea * fold, el, ctx);
          if (ps.content.replace(/["']/g, '').trim()) push('text', ps.color, under, Math.min(parea, 200), el, ctx);
        }
      }
    }

    // children, open shadow roots, same-origin iframes
    for (const child of el.children) visit(child);
    if (el.shadowRoot) for (const child of el.shadowRoot.children) visit(child);
    if (el.tagName === 'IFRAME') {
      try {
        const doc = el.contentDocument;
        if (doc && doc.body) visit(doc.body);
      } catch (e) { /* cross-origin */ }
    }
  }

  // page canvas: html/body background counts as the base layer
  const root = document.documentElement;
  const pageArea = root.scrollWidth * Math.min(root.scrollHeight, 20000);
  const baseBg = effectiveBg(document.body || root);
  const base = { kind: 'bg', color: baseBg.color, under: null, weight: pageArea, sel: 'body', button: false, link: false };
  samples.push(base);
  if (baseBg.owner) bgSampleOf.set(baseBg.owner, base);
  bgCache.set(root, baseBg);
  if (document.body) { bgCache.set(document.body, baseBg); for (const c of document.body.children) visit(c); }

  // declared color tokens (CSS custom properties on :root)
  const declared = {};
  const rootStyle = getComputedStyle(root);
  for (let i = 0; i < rootStyle.length && Object.keys(declared).length < 300; i++) {
    const name = rootStyle[i];
    if (!name.startsWith('--')) continue;
    const v = rootStyle.getPropertyValue(name).trim();
    if (/^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\(|oklab\(|color\()/i.test(v)) declared[name] = v;
  }

  // framework detection
  const w = window;
  const html = document.documentElement.outerHTML.slice(0, 200000);
  let framework = null;
  if (w.__NEXT_DATA__ || document.getElementById('__next') || /\/_next\//.test(html)) framework = 'next';
  else if (w.__NUXT__ || document.getElementById('__nuxt')) framework = 'nuxt';
  else if (document.querySelector('[ng-version]')) framework = 'angular';
  else if (/\/wp-content\//.test(html)) framework = 'wordpress';
  else if (document.documentElement.getAttribute('data-wf-site')) framework = 'webflow';
  else if (w.Shopify) framework = 'shopify';
  else if (document.querySelector('[data-reactroot]') || Object.keys(document.getElementById('root') || {}).some((k) => k.startsWith('__react'))) framework = 'react';
  else if (document.querySelector('[data-v-app]') || w.__VUE__) framework = 'vue';
  else if (document.querySelector('[data-svelte-h]') || /svelte-/.test(html)) framework = 'svelte';
  else if (document.querySelector('astro-island')) framework = 'astro';

  return { samples, framework, declared, elementCount, truncated };
})()
