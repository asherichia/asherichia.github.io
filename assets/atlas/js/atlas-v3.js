/**
 * Atlas v3 engine:
 * - Natural Earth 50m world countries + US Atlas 10m 50 states (+DC)
 * - Smooth trackpad-normalized logarithmic wheel zoom (no runaway zoom!)
 * - Dashed X/Y crosshair lines (active pin + faint hover tracking + edge lat/lon badges)
 * - Vector halftone Agar dot fills (scale-compensated on zoom)
 * - Circular Agar reticle pointer
 * - Floating Desk postcard (with dock left/right & hide/show controls)
 * Strictly safe DOM APIs (zero innerHTML / outerHTML / insertAdjacentHTML).
 */
(function (global) {
  'use strict';

  const T = global.TravelMap;
  const reducedMotion = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const PRESETS = {
    world:  { lonMin: -168, lonMax: 178, latMin: -56, latMax: 78 },
    us:     { lonMin: -129, lonMax: -65, latMin: 23,  latMax: 51 },
    europe: { lonMin: -26,  lonMax: 33,  latMin: 35,  latMax: 67 },
    asia:   { lonMin: 98,   lonMax: 150, latMin: 20,  latMax: 50 },
    south:  { lonMin: -82,  lonMax: -46, latMin: -56, latMax: 16 },
  };

  let v3Promise = null;
  function loadHighResData(basePrefix = '..') {
    if (!v3Promise) {
      v3Promise = Promise.all([
        fetch(`${basePrefix}/assets/atlas/data/world-50m-decoded.json`).then(r => {
          if (!r.ok) throw new Error(`World 50m HTTP ${r.status}`);
          return r.json();
        }),
        fetch(`${basePrefix}/assets/atlas/data/us-states-10m-decoded.json`).then(r => {
          if (!r.ok) throw new Error(`US 10m HTTP ${r.status}`);
          return r.json();
        }),
        fetch(`${basePrefix}/assets/atlas/data/travels.json`).then(r => {
          if (!r.ok) throw new Error(`Travels HTTP ${r.status}`);
          return r.json();
        }),
      ]).then(([world, us, travels]) => ({
        countries: world.countries || [],
        usStates: us.states || [],
        trips: Array.isArray(travels.trips) ? travels.trips : [],
      }));
    }
    return v3Promise;
  }

  function buildVisitedIndex(trips) {
    const byCountry = new Map();
    const byState = new Map();
    trips.forEach((trip, idx) => {
      if (trip.state) {
        if (!byState.has(trip.state)) byState.set(trip.state, []);
        byState.get(trip.state).push({ trip, idx });
      } else {
        const key = trip.mapCountry || trip.country;
        if (!byCountry.has(key)) byCountry.set(key, []);
        byCountry.get(key).push({ trip, idx });
      }
    });
    return { byCountry, byState };
  }

  function createAgarPatterns(defs, opts = {}) {
    const spacing = opts.spacing || 5.4;
    const radius = opts.radius || 1.4;
    const bgAlpha = opts.bgAlpha !== undefined ? opts.bgAlpha : 0.14;
    const dotAlpha = opts.dotAlpha !== undefined ? opts.dotAlpha : 0.72;
    const out = {};
    for (const [name, acc] of Object.entries(T.ACCENTS)) {
      const id = `v3-agar-${name}`;
      out[name] = `url(#${id})`;
      const pat = T.svgEl('pattern', { id, width: spacing, height: spacing, patternUnits: 'userSpaceOnUse' });
      pat.appendChild(T.svgEl('rect', { width: spacing, height: spacing, fill: `rgba(${acc.rgb.join(',')},${bgAlpha})` }));
      pat.appendChild(T.svgEl('circle', { cx: spacing * 0.5, cy: spacing * 0.5, r: radius, fill: `rgba(${acc.rgb.join(',')},${dotAlpha})` }));
      defs.appendChild(pat);
    }
    const uId = 'v3-agar-unvisited';
    out.unvisited = `url(#${uId})`;
    const upat = T.svgEl('pattern', { id: uId, width: spacing + 1.8, height: spacing + 1.8, patternUnits: 'userSpaceOnUse' });
    upat.appendChild(T.svgEl('rect', { width: spacing + 1.8, height: spacing + 1.8, fill: '#f3f6f9' }));
    upat.appendChild(T.svgEl('circle', { cx: (spacing + 1.8) * 0.5, cy: (spacing + 1.8) * 0.5, r: 0.65, fill: 'rgba(51,51,51,0.11)' }));
    defs.appendChild(upat);
    return out;
  }

  /**
   * styleMode:
   *  - 'agar': visited countries/states filled with halftone agar dots; clean unvisited paper
   *  - 'agar-full': faint dotted unvisited land + rich halftone agar dots on visited regions
   *  - 'agar-hover': clean pastel wash at rest, halftone agar dots revealed on hover/selection
   */
  function createDeskAtlas(mountEl, data, opts = {}) {
    const W = opts.width || 1100;
    const H = opts.height || 500;
    const MAX_ZOOM = opts.maxZoom || 10.0;
    const styleMode = opts.styleMode || 'agar';
    const clusterMode = opts.clusterMode || 'none'; // 'none' | 'badge' | 'ring' | 'spread'
    const onSelectTrip = opts.onSelectTrip || (() => {});
    const onZoomChange = opts.onZoomChange || (() => {});
    let showXY = opts.showXY !== false;

    const { countries, usStates, trips } = data;
    const visited = buildVisitedIndex(trips);
    const project = T.createNaturalEarthProjector(W, H, {
      padX: opts.padX !== undefined ? opts.padX : 12,
      padY: opts.padY !== undefined ? opts.padY : 10,
      cropAntarctica: true,
    });

    const svg = T.svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'world-svg-v3',
      role: 'img',
      'aria-label': 'High-resolution interactive world map with visited countries and US states',
      preserveAspectRatio: 'xMidYMid meet',
    });

    const defs = T.svgEl('defs');
    const agarPats = createAgarPatterns(defs, opts.agarOpts);
    const patternNodes = Array.from(defs.querySelectorAll('pattern'));
    svg.appendChild(defs);

    if (opts.showGraticule !== false) {
      svg.appendChild(T.svgEl('path', {
        d: T.buildGraticuleD(project, { latStep: 30, lonStep: 30 }),
        fill: 'none',
        stroke: 'rgba(51,51,51,0.065)',
        'stroke-width': 0.65,
        'stroke-dasharray': '2 4',
        'vector-effect': 'non-scaling-stroke',
      }));
    }

    const countryLayer = T.svgEl('g', { class: 'layer-countries' });
    const stateLayer = T.svgEl('g', { class: 'layer-us-states' });
    const xyLayer = T.svgEl('g', { class: 'layer-xy' });

    // Dashed X / Y lines (from v1 Ledger minimap!)
    const activeLineH = T.svgEl('line', { x1: 0, x2: W, y1: 0, y2: 0, stroke: 'rgba(63,139,135,0.65)', 'stroke-width': 0.9, 'stroke-dasharray': '3 3', 'vector-effect': 'non-scaling-stroke', opacity: '0', 'pointer-events': 'none' });
    const activeLineV = T.svgEl('line', { y1: 0, y2: H, x1: 0, x2: 0, stroke: 'rgba(63,139,135,0.65)', 'stroke-width': 0.9, 'stroke-dasharray': '3 3', 'vector-effect': 'non-scaling-stroke', opacity: '0', 'pointer-events': 'none' });
    const hoverLineH = T.svgEl('line', { x1: 0, x2: W, y1: 0, y2: 0, stroke: 'rgba(51,51,51,0.22)', 'stroke-width': 0.7, 'stroke-dasharray': '2 4', 'vector-effect': 'non-scaling-stroke', opacity: '0', 'pointer-events': 'none' });
    const hoverLineV = T.svgEl('line', { y1: 0, y2: H, x1: 0, x2: 0, stroke: 'rgba(51,51,51,0.22)', 'stroke-width': 0.7, 'stroke-dasharray': '2 4', 'vector-effect': 'non-scaling-stroke', opacity: '0', 'pointer-events': 'none' });
    xyLayer.appendChild(hoverLineH);
    xyLayer.appendChild(hoverLineV);
    xyLayer.appendChild(activeLineH);
    xyLayer.appendChild(activeLineV);

    const regionRefs = [];
    let hoveredRegion = null;
    let activeTripIdx = -1;

    function baseFillFor(isVisited, accentName) {
      if (!isVisited) return styleMode === 'agar-full' ? agarPats.unvisited : '#f2f5f8';
      const acc = T.accentFor(accentName);
      if (styleMode === 'agar-hover') return `rgba(${acc.rgb.join(',')},0.34)`;
      return agarPats[accentName] || agarPats.blue;
    }

    function highlightFillFor(acc, accentName) {
      if (styleMode === 'agar-hover') return agarPats[accentName] || agarPats.blue;
      return agarPats[accentName] || `rgba(${acc.rgb.join(',')},0.48)`;
    }

    function bindRegion(path, meta) {
      path.addEventListener('pointerenter', () => {
        hoveredRegion = meta;
        syncRegionColors();
      });
      path.addEventListener('pointerleave', () => {
        if (hoveredRegion === meta) hoveredRegion = null;
        syncRegionColors();
      });
      path.addEventListener('click', () => {
        if (pan.moved) return;
        if (meta.isVisited && meta.entries.length > 0) {
          onSelectTrip(meta.entries[0].idx, true);
        }
      });
      regionRefs.push(meta);
    }

    for (let i = 0; i < countries.length; i++) {
      const c = countries[i];
      const d = T.polygonsToPathD(c.p, project, { cropAntarctica: true });
      if (!d) continue;
      const entries = visited.byCountry.get(c.name) || [];
      const isVisited = entries.length > 0;
      const accentName = isVisited ? entries[0].trip.accent : null;
      const acc = isVisited ? T.accentFor(accentName) : null;
      const baseFill = baseFillFor(isVisited, accentName);
      const path = T.svgEl('path', {
        d,
        class: `region-v3${isVisited ? ' is-visited' : ''}`,
        fill: baseFill,
        stroke: isVisited ? acc.hex : 'rgba(51,51,51,0.20)',
        'stroke-width': isVisited ? 0.85 : 0.45,
        'stroke-linejoin': 'round',
      });
      countryLayer.appendChild(path);
      bindRegion(path, { path, label: c.name, isVisited, entries, accentName, acc, baseFill });
    }

    for (let i = 0; i < usStates.length; i++) {
      const st = usStates[i];
      const d = T.polygonsToPathD(st.p, project, { cropAntarctica: false });
      if (!d) continue;
      const entries = visited.byState.get(st.id) || [];
      const isVisited = entries.length > 0;
      const accentName = isVisited ? entries[0].trip.accent : null;
      const acc = isVisited ? T.accentFor(accentName) : null;
      const baseFill = baseFillFor(isVisited, accentName);
      const path = T.svgEl('path', {
        d,
        class: `region-v3${isVisited ? ' is-visited' : ''}`,
        fill: baseFill,
        stroke: isVisited ? acc.hex : 'rgba(51,51,51,0.25)',
        'stroke-width': isVisited ? 0.9 : 0.42,
        'stroke-linejoin': 'round',
      });
      stateLayer.appendChild(path);
      bindRegion(path, { path, label: `${st.name}, US`, isVisited, entries, accentName, acc, baseFill });
    }

    const leaderLayer = T.svgEl('g', { class: 'layer-leaders', 'pointer-events': 'none' });
    const pinLayer = T.svgEl('g', { class: 'layer-pins' });
    const clusterLayer = T.svgEl('g', { class: 'layer-clusters' });
    const labelLayer = T.svgEl('g', { class: 'layer-labels', 'pointer-events': 'none' });
    svg.appendChild(countryLayer);
    svg.appendChild(stateLayer);
    svg.appendChild(xyLayer);
    svg.appendChild(leaderLayer);
    svg.appendChild(pinLayer);
    svg.appendChild(clusterLayer);
    svg.appendChild(labelLayer);

    const pinRefs = trips.map((trip, i) => {
      const [x, y] = project(trip.lng, trip.lat);
      const acc = T.accentFor(trip.accent);
      const g = T.svgEl('g', {
        class: 'map-pin',
        tabindex: '0',
        role: 'button',
        'aria-label': trip.stateName ? `${trip.place}, ${trip.stateName}` : `${trip.place}, ${trip.country}`,
      });
      const hit = T.svgEl('circle', { cx: x, cy: y, r: 10, fill: 'transparent' });
      const halo = T.svgEl('circle', { cx: x, cy: y, r: 9, class: 'pin-halo', fill: acc.soft, stroke: acc.hex, 'stroke-width': 1.2, opacity: '0' });
      const dot = T.svgEl('circle', { cx: x, cy: y, r: 3.8, class: 'pin-dot', fill: acc.hex, stroke: '#fff', 'stroke-width': 1.15 });
      const label = T.svgEl('text', {
        x: x > W - 140 ? x - 11 : x + 11,
        y: y + 3.4,
        'text-anchor': x > W - 140 ? 'end' : 'start',
        'font-family': 'Roboto Mono, monospace',
        'font-size': 10,
        'font-weight': '700',
        fill: '#111',
        stroke: 'rgba(255,255,255,0.92)',
        'stroke-width': 3,
        'paint-order': 'stroke',
        opacity: '0',
      });
      label.textContent = trip.place;
      g.appendChild(hit);
      g.appendChild(halo);
      g.appendChild(dot);
      labelLayer.appendChild(label);
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        if (pan.moved) return;
        if (typeof g.blur === 'function') g.blur();
        onSelectTrip(i, true);
      });
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectTrip(i, false);
        }
      });
      pinLayer.appendChild(g);
      return { g, hit, halo, dot, label, x, y, trip, acc, idx: i };
    });

    function syncRegionColors() {
      regionRefs.forEach(r => {
        const isActive = activeTripIdx >= 0 && r.entries.some(e => e.idx === activeTripIdx);
        const isHover = hoveredRegion === r;
        if (r.isVisited) {
          r.path.setAttribute('fill', (isActive || isHover) ? highlightFillFor(r.acc, r.accentName) : r.baseFill);
          r.path.setAttribute('stroke', r.acc.hex);
          r.path.setAttribute('stroke-width', isActive ? '1.35' : (isHover ? '1.15' : '0.82'));
        } else {
          r.path.setAttribute('fill', isHover ? '#e7edf2' : r.baseFill);
        }
      });
    }

    // Overlays (reticle, tooltip, axis badges)
    const reticle = T.el('div', { className: 'reticle-v3', 'aria-hidden': 'true' });
    const tip = T.el('div', { className: 'tip-v3', 'aria-hidden': 'true' });
    const badgeX = T.el('div', { className: 'axis-badge axis-x', 'aria-hidden': 'true' });
    const badgeY = T.el('div', { className: 'axis-badge axis-y', 'aria-hidden': 'true' });
    mountEl.classList.add('pan-frame-v3');
    mountEl.replaceChildren(svg, reticle, tip, badgeX, badgeY);

    let vb = { x: 0, y: 0, w: W, h: H };
    let animId = null;
    const pan = { active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0, pointers: new Map(), pinchDist: 0 };

    function clampVB(next) {
      const w = Math.max(W / MAX_ZOOM, Math.min(W, next.w));
      const h = w * (H / W);
      const x = Math.max(-W * 0.08, Math.min(W * 1.08 - w, next.x));
      const y = Math.max(-H * 0.08, Math.min(H * 1.08 - h, next.y));
      return { x, y, w, h };
    }

    function syncAxisBadges() {
      if (!showXY || activeTripIdx < 0) {
        badgeX.classList.remove('is-on');
        badgeY.classList.remove('is-on');
        return;
      }
      const p = pinRefs[activeTripIdx];
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const sx = ((p.x - vb.x) / vb.w) * rect.width;
      const sy = ((p.y - vb.y) / vb.h) * rect.height;
      const ew = p.trip.lng >= 0 ? 'E' : 'W';
      const ns = p.trip.lat >= 0 ? 'N' : 'S';
      if (sx > 28 && sx < rect.width - 28) {
        badgeX.style.left = `${sx.toFixed(1)}px`;
        badgeX.textContent = `${Math.abs(p.trip.lng).toFixed(1)}°${ew}`;
        badgeX.classList.add('is-on');
      } else badgeX.classList.remove('is-on');
      if (sy > 20 && sy < rect.height - 20) {
        badgeY.style.top = `${sy.toFixed(1)}px`;
        badgeY.textContent = `${Math.abs(p.trip.lat).toFixed(1)}°${ns}`;
        const fc = mountEl.parentElement && mountEl.parentElement.querySelector('.float-card-v3');
        const cardOpenLeft = fc && !fc.hidden && !fc.classList.contains('dock-right');
        badgeY.classList.toggle('on-right', Boolean(cardOpenLeft));
        badgeY.classList.add('is-on');
      } else badgeY.classList.remove('is-on');
    }

    function applyVB(next) {
      vb = clampVB(next);
      svg.setAttribute('viewBox', `${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${vb.h.toFixed(2)}`);
      const zoom = W / vb.w;
      const inv = 1 / Math.pow(zoom, 0.78);
      const patScale = (1 / Math.pow(zoom, 0.86)).toFixed(3);
      patternNodes.forEach(pat => pat.setAttribute('patternTransform', `scale(${patScale})`));

      // Recompute screen-space clustering / ring / collision spread cleanly on zoom
      clusterLayer.replaceChildren();
      const clusterThresholdSvg = 20 * (vb.w / W); // ~20px at nominal 1120px width
      const showPins = new Set(pinRefs.map(p => p.idx));
      const offsets = new Map();

      if (clusterMode === 'badge' || clusterMode === 'ring') {
        const used = new Set();
        for (let i = 0; i < pinRefs.length; i++) {
          if (used.has(i)) continue;
          const group = [pinRefs[i]];
          used.add(i);
          for (let j = i + 1; j < pinRefs.length; j++) {
            if (used.has(j)) continue;
            // Ring mode groups strictly by country/US state below zoom 2.4x; badge merges by screen distance
            const sameArea = clusterMode === 'ring'
              ? (zoom < 2.5 && (pinRefs[i].trip.state || pinRefs[i].trip.mapCountry) === (pinRefs[j].trip.state || pinRefs[j].trip.mapCountry))
              : Math.hypot(pinRefs[i].x - pinRefs[j].x, pinRefs[i].y - pinRefs[j].y) < clusterThresholdSvg;
            if (sameArea) {
              group.push(pinRefs[j]);
              used.add(j);
            }
          }
          if (group.length > 1) {
            group.forEach(p => showPins.delete(p.idx));
            const cx = group.reduce((s, p) => s + p.x, 0) / group.length;
            const cy = group.reduce((s, p) => s + p.y, 0) / group.length;
            const lead = group[0];
            const acc = lead.acc;
            const cg = T.svgEl('g', {
              class: 'map-pin',
              tabindex: '0',
              role: 'button',
              'aria-label': `${group.length} trips near ${lead.trip.stateName || lead.trip.country} — click to zoom in`,
            });
            const outerR = (clusterMode === 'ring' ? 7.4 : 8.6) * inv;
            const hit = T.svgEl('circle', { cx, cy, r: 12 * inv, fill: 'transparent' });
            cg.appendChild(hit);
            if (clusterMode === 'ring') {
              // Subtle concentric double ring — zero numeric clutter!
              cg.appendChild(T.svgEl('circle', {
                cx, cy, r: outerR, fill: `rgba(${acc.rgb.join(',')},0.16)`,
                stroke: acc.hex, 'stroke-width': (1.25 * inv).toFixed(2),
              }));
              cg.appendChild(T.svgEl('circle', {
                cx, cy, r: 4.1 * inv, fill: acc.hex,
                stroke: '#fff', 'stroke-width': (1.15 * inv).toFixed(2),
              }));
            } else {
              // Clean muted count badge!
              cg.appendChild(T.svgEl('circle', {
                cx, cy, r: outerR, fill: acc.hex,
                stroke: '#fff', 'stroke-width': (1.6 * inv).toFixed(2),
              }));
              const txt = T.svgEl('text', {
                x: cx, y: cy + 3.1 * inv,
                'text-anchor': 'middle',
                'font-family': 'Roboto Mono, monospace',
                'font-size': (8.8 * inv).toFixed(2),
                'font-weight': '700',
                fill: '#fff',
              });
              txt.textContent = String(group.length);
              cg.appendChild(txt);
            }
            cg.addEventListener('click', (e) => {
              e.stopPropagation();
              if (pan.moved) return;
              if (typeof cg.blur === 'function') cg.blur();
              // Zoom smoothly to fit all pins in the cluster!
              const minX = Math.min(...group.map(p => p.x));
              const maxX = Math.max(...group.map(p => p.x));
              const minY = Math.min(...group.map(p => p.y));
              const maxY = Math.max(...group.map(p => p.y));
              const spanW = Math.max(W / 6.2, (maxX - minX) * 2.4 + W / 9);
              const spanH = Math.max(H / 6.2, (maxY - minY) * 2.4 + H / 9);
              let bw = spanW, bh = spanH;
              const asp = W / H;
              if (bw / bh > asp) bh = bw / asp;
              else bw = bh * asp;
              animateToVB({ x: cx - bw * 0.5, y: cy - bh * 0.5, w: bw, h: bh });
              onSelectTrip(lead.idx, false);
            });
            clusterLayer.appendChild(cg);
          }
        }
      } else if (clusterMode === 'spread' && zoom < 3.0) {
        // Tiny deterministic radial spread so co-located pins fan cleanly around their country
        const byArea = new Map();
        pinRefs.forEach(p => {
          const k = p.trip.state || p.trip.mapCountry || p.trip.country;
          if (!byArea.has(k)) byArea.set(k, []);
          byArea.get(k).push(p);
        });
        const spreadR = 7.2 * inv;
        byArea.forEach(group => {
          if (group.length <= 1) return;
          group.forEach((p, k) => {
            const ang = (k / group.length) * Math.PI * 2 - Math.PI * 0.5;
            offsets.set(p.idx, [Math.cos(ang) * spreadR, Math.sin(ang) * spreadR]);
          });
        });
      }

      // Collision repulsion + dotted leader lines for close visible pins (e.g., Iceland, CA, UK, Italy)
      leaderLayer.replaceChildren();
      const dispPos = new Map();
      const visibleList = pinRefs.filter(p => showPins.has(p.idx));
      visibleList.forEach(p => dispPos.set(p.idx, { x: p.x, y: p.y }));

      const minDistSvg = 14.5 * (vb.w / W);
      if (visibleList.length > 1) {
        for (let iter = 0; iter < 10; iter++) {
          for (let i = 0; i < visibleList.length; i++) {
            for (let j = i + 1; j < visibleList.length; j++) {
              const a = dispPos.get(visibleList[i].idx);
              const b = dispPos.get(visibleList[j].idx);
              let dx = b.x - a.x;
              let dy = b.y - a.y;
              let dist = Math.hypot(dx, dy);
              if (dist < minDistSvg) {
                if (dist < 0.01) {
                  // Deterministic seed angle so identical/near-identical coords separate evenly
                  const ang = ((i * 2.39996 + j * 1.1) % (Math.PI * 2));
                  dx = Math.cos(ang); dy = Math.sin(ang); dist = 1;
                }
                const push = (minDistSvg - dist) * 0.52;
                const ux = dx / dist, uy = dy / dist;
                a.x -= ux * push; a.y -= uy * push;
                b.x += ux * push; b.y += uy * push;
              }
            }
          }
        }
        // Softly leash offset pins so they stay close to their real geographic home
        const maxOffset = 22 * (vb.w / W);
        visibleList.forEach(p => {
          const cur = dispPos.get(p.idx);
          const ox = cur.x - p.x, oy = cur.y - p.y;
          const d = Math.hypot(ox, oy);
          if (d > maxOffset) {
            cur.x = p.x + (ox / d) * maxOffset;
            cur.y = p.y + (oy / d) * maxOffset;
          }
        });
      }

      pinRefs.forEach(p => {
        const visible = showPins.has(p.idx);
        p.g.style.display = visible ? '' : 'none';
        p.label.style.display = visible ? '' : 'none';
        if (!visible) return;
        const on = p.idx === activeTripIdx;
        const extra = offsets.get(p.idx) || [0, 0];
        const dp = dispPos.get(p.idx) || { x: p.x, y: p.y };
        const px = dp.x + extra[0], py = dp.y + extra[1];
        const movedDist = Math.hypot(px - p.x, py - p.y);
        if (movedDist > 2.2 * (vb.w / W)) {
          leaderLayer.appendChild(T.svgEl('line', {
            x1: p.x.toFixed(2), y1: p.y.toFixed(2),
            x2: px.toFixed(2), y2: py.toFixed(2),
            stroke: `rgba(${p.acc.rgb.join(',')},0.72)`,
            'stroke-width': (0.85 * inv).toFixed(2),
            'stroke-dasharray': `${(1.8 * inv).toFixed(2)} ${(1.8 * inv).toFixed(2)}`,
          }));
          leaderLayer.appendChild(T.svgEl('circle', {
            cx: p.x.toFixed(2), cy: p.y.toFixed(2),
            r: (1.5 * inv).toFixed(2),
            fill: p.acc.hex,
          }));
        }
        p.hit.setAttribute('cx', px.toFixed(2)); p.hit.setAttribute('cy', py.toFixed(2));
        p.halo.setAttribute('cx', px.toFixed(2)); p.halo.setAttribute('cy', py.toFixed(2));
        p.dot.setAttribute('cx', px.toFixed(2)); p.dot.setAttribute('cy', py.toFixed(2));
        p.hit.setAttribute('r', (8.2 * inv).toFixed(2));
        p.halo.setAttribute('r', ((on ? 10.5 : 8) * inv).toFixed(2));
        p.halo.setAttribute('stroke-width', (1.2 * inv).toFixed(2));
        p.dot.setAttribute('r', ((on ? 4.8 : (clusterMode === 'spread' && zoom < 2.0 ? 2.9 : 3.5)) * inv).toFixed(2));
        p.dot.setAttribute('stroke-width', (1.1 * inv).toFixed(2));
        p.label.setAttribute('font-size', (10 * inv).toFixed(2));
        p.label.setAttribute('stroke-width', (2.8 * inv).toFixed(2));
        const dx = (px > W - 140 ? -11 : 11) * inv;
        p.label.setAttribute('x', (px + dx).toFixed(2));
        p.label.setAttribute('y', (py + 3.4 * inv).toFixed(2));
      });
      syncAxisBadges();
      onZoomChange(zoom);
    }

    function animateToVB(target) {
      if (animId !== null) { cancelAnimationFrame(animId); animId = null; }
      const dest = clampVB(target);
      if (reducedMotion) { applyVB(dest); return; }
      const start = { ...vb };
      const t0 = performance.now();
      const dur = 360;
      function step(now) {
        const u = Math.min(1, (now - t0) / dur);
        const e = 1 - Math.pow(1 - u, 3);
        applyVB({
          x: start.x + (dest.x - start.x) * e,
          y: start.y + (dest.y - start.y) * e,
          w: start.w + (dest.w - start.w) * e,
          h: start.h + (dest.h - start.h) * e,
        });
        if (u < 1) animId = requestAnimationFrame(step);
        else animId = null;
      }
      animId = requestAnimationFrame(step);
    }

    function zoomAt(factor, clientX, clientY) {
      const rect = svg.getBoundingClientRect();
      const nx = clientX !== undefined ? (clientX - rect.left) / (rect.width || 1) : 0.5;
      const ny = clientY !== undefined ? (clientY - rect.top) / (rect.height || 1) : 0.5;
      const nw = vb.w / factor;
      const nh = nw * (H / W);
      const fx = vb.x + nx * vb.w;
      const fy = vb.y + ny * vb.h;
      animateToVB({ x: fx - nx * nw, y: fy - ny * nh, w: nw, h: nh });
    }

    function fitPreset(name) {
      const pr = PRESETS[name] || PRESETS.world;
      if (name === 'world') { animateToVB({ x: 0, y: 0, w: W, h: H }); return; }
      const p1 = project(pr.lonMin, pr.latMax);
      const p2 = project(pr.lonMax, pr.latMin);
      let bw = Math.abs(p2[0] - p1[0]);
      let bh = Math.abs(p2[1] - p1[1]);
      const cx = (p1[0] + p2[0]) * 0.5;
      const cy = (p1[1] + p2[1]) * 0.5;
      const asp = W / H;
      if (bw / bh > asp) bh = bw / asp;
      else bw = bh * asp;
      animateToVB({ x: cx - bw * 0.5, y: cy - bh * 0.5, w: bw, h: bh });
    }

    function focusTrip(trip, minZoom = 2.8) {
      const [px, py] = project(trip.lng, trip.lat);
      const targetZoom = Math.max(W / vb.w, minZoom);
      const nw = W / targetZoom;
      const nh = nw * (H / W);
      animateToVB({ x: px - nw * 0.5, y: py - nh * 0.5, w: nw, h: nh });
    }

    function syncActiveXY() {
      if (!showXY || activeTripIdx < 0) {
        activeLineH.setAttribute('opacity', '0');
        activeLineV.setAttribute('opacity', '0');
        syncAxisBadges();
        return;
      }
      const p = pinRefs[activeTripIdx];
      activeLineH.setAttribute('y1', p.y); activeLineH.setAttribute('y2', p.y);
      activeLineV.setAttribute('x1', p.x); activeLineV.setAttribute('x2', p.x);
      activeLineH.setAttribute('stroke', `rgba(${p.acc.rgb.join(',')},0.72)`);
      activeLineV.setAttribute('stroke', `rgba(${p.acc.rgb.join(',')},0.72)`);
      activeLineH.setAttribute('opacity', '1');
      activeLineV.setAttribute('opacity', '1');
      syncAxisBadges();
    }

    // Trackpad-normalized smooth logarithmic wheel zoom!
    mountEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (animId !== null) { cancelAnimationFrame(animId); animId = null; }
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= 400;
      dy = Math.max(-65, Math.min(65, dy));
      const sens = e.ctrlKey ? 0.0042 : 0.0020; // Gentle on trackpad scroll & pinch!
      const factor = Math.exp(-dy * sens);
      const rect = svg.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / (rect.width || 1);
      const ny = (e.clientY - rect.top) / (rect.height || 1);
      const targetW = Math.max(W / MAX_ZOOM, Math.min(W, vb.w / factor));
      const targetH = targetW * (H / W);
      const fx = vb.x + nx * vb.w;
      const fy = vb.y + ny * vb.h;
      applyVB({ x: fx - nx * targetW, y: fy - ny * targetH, w: targetW, h: targetH });
    }, { passive: false });

    mountEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.float-card-v3')) return;
      if (animId !== null) { cancelAnimationFrame(animId); animId = null; }
      pan.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pan.pointers.size === 1) {
        pan.active = true; pan.moved = false;
        pan.startX = e.clientX; pan.startY = e.clientY;
        pan.origX = vb.x; pan.origY = vb.y;
      } else if (pan.pointers.size === 2) {
        const pts = [...pan.pointers.values()];
        pan.pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      }
      mountEl.classList.add('is-dragging');
    });

    mountEl.addEventListener('pointermove', (e) => {
      const mRect = mountEl.getBoundingClientRect();
      const lx = e.clientX - mRect.left;
      const ly = e.clientY - mRect.top;

      if (e.pointerType !== 'touch') {
        reticle.style.transform = `translate(${lx.toFixed(1)}px, ${ly.toFixed(1)}px)`;
        reticle.classList.add('is-on');

        if (showXY) {
          const sx = vb.x + (lx / (mRect.width || 1)) * vb.w;
          const sy = vb.y + (ly / (mRect.height || 1)) * vb.h;
          hoverLineH.setAttribute('y1', sy); hoverLineH.setAttribute('y2', sy); hoverLineH.setAttribute('opacity', '1');
          hoverLineV.setAttribute('x1', sx); hoverLineV.setAttribute('x2', sx); hoverLineV.setAttribute('opacity', '1');
        }

        if (hoveredRegion) {
          const acc = hoveredRegion.isVisited ? hoveredRegion.acc : null;
          reticle.style.borderColor = acc ? acc.hex : 'rgba(51,51,51,0.45)';
          reticle.style.backgroundColor = acc ? `rgba(${acc.rgb.join(',')},0.10)` : 'rgba(104,152,186,0.04)';
          tip.replaceChildren(
            T.el('strong', { textContent: hoveredRegion.label }),
            T.el('span', { className: 'tip-sub', style: { color: acc ? acc.hex : '#888' }, textContent: hoveredRegion.isVisited ? 'visited' : 'not yet' })
          );
          const flipX = lx > mRect.width - 170;
          const tx = flipX ? lx - 14 : lx + 42;
          const ty = ly < 38 ? ly + 42 : ly - 10;
          tip.style.transform = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px)${flipX ? ' translateX(-100%)' : ''}`;
          tip.classList.add('is-on');
        } else {
          reticle.style.borderColor = 'rgba(51,51,51,0.42)';
          reticle.style.backgroundColor = 'rgba(104,152,186,0.04)';
          tip.classList.remove('is-on');
        }
      }

      if (!pan.pointers.has(e.pointerId)) return;
      pan.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pan.pointers.size === 2) {
        const pts = [...pan.pointers.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        if (pan.pinchDist > 10) {
          const ratio = dist / pan.pinchDist;
          const midX = (pts[0].x + pts[1].x) * 0.5;
          const midY = (pts[0].y + pts[1].y) * 0.5;
          const rect = svg.getBoundingClientRect();
          const nx = (midX - rect.left) / (rect.width || 1);
          const ny = (midY - rect.top) / (rect.height || 1);
          const fx = vb.x + nx * vb.w;
          const fy = vb.y + ny * vb.h;
          const nw = vb.w / ratio;
          const nh = nw * (H / W);
          applyVB({ x: fx - nx * nw, y: fy - ny * nh, w: nw, h: nh });
        }
        pan.pinchDist = dist; pan.moved = true;
        return;
      }

      if (!pan.active) return;
      const dx = e.clientX - pan.startX;
      const dy = e.clientY - pan.startY;
      if (Math.hypot(dx, dy) > 4) pan.moved = true;
      if (pan.moved) {
        const rect = svg.getBoundingClientRect();
        applyVB({
          x: pan.origX - dx * (vb.w / (rect.width || 1)),
          y: pan.origY - dy * (vb.h / (rect.height || 1)),
          w: vb.w, h: vb.h,
        });
      }
    });

    function endPointer(e) {
      pan.pointers.delete(e.pointerId);
      if (pan.pointers.size === 0) {
        pan.active = false;
        mountEl.classList.remove('is-dragging');
        setTimeout(() => { pan.moved = false; }, 0);
      }
    }
    mountEl.addEventListener('pointerup', endPointer);
    mountEl.addEventListener('pointercancel', endPointer);
    mountEl.addEventListener('pointerleave', () => {
      reticle.classList.remove('is-on');
      tip.classList.remove('is-on');
      hoverLineH.setAttribute('opacity', '0');
      hoverLineV.setAttribute('opacity', '0');
    });
    mountEl.addEventListener('dblclick', (e) => zoomAt(1.5, e.clientX, e.clientY));

    function setActiveTrip(idx) {
      activeTripIdx = idx;
      syncRegionColors();
      pinRefs.forEach(p => {
        const on = p.idx === activeTripIdx;
        p.halo.setAttribute('opacity', on ? '0.95' : '0');
        p.label.setAttribute('opacity', on ? '1' : '0');
      });
      syncActiveXY();
      applyVB(vb);
    }

    function previewHoverTrip(idx) {
      if (!showXY) return;
      if (idx < 0 || idx >= pinRefs.length) {
        hoverLineH.setAttribute('opacity', '0');
        hoverLineV.setAttribute('opacity', '0');
        return;
      }
      const p = pinRefs[idx];
      hoverLineH.setAttribute('y1', p.y); hoverLineH.setAttribute('y2', p.y); hoverLineH.setAttribute('opacity', '1');
      hoverLineV.setAttribute('x1', p.x); hoverLineV.setAttribute('x2', p.x); hoverLineV.setAttribute('opacity', '1');
    }

    function setShowXY(on) {
      showXY = Boolean(on);
      if (!showXY) {
        hoverLineH.setAttribute('opacity', '0');
        hoverLineV.setAttribute('opacity', '0');
      }
      syncActiveXY();
    }

    global.addEventListener('resize', syncAxisBadges, { passive: true });
    setActiveTrip(0);

    return {
      svg,
      setActiveTrip,
      previewHoverTrip,
      setShowXY,
      zoomIn: () => zoomAt(1.32),
      zoomOut: () => zoomAt(1 / 1.32),
      reset: () => fitPreset('world'),
      fitPreset,
      focusTrip,
      syncAxisBadges,
    };
  }

  function buildInlineLinks(prefix, items, onClickItem) {
    if (!items || !items.length) return null;
    const row = T.el('div', { className: 'fc-subline' }, prefix);
    items.forEach((item, i) => {
      if (i > 0) row.appendChild(document.createTextNode(', '));
      if (typeof onClickItem === 'function') {
        row.appendChild(T.el('button', {
          type: 'button',
          className: 'fc-inline-link',
          textContent: item.label,
          onClick: (e) => { e.stopPropagation(); onClickItem(item); },
        }));
      } else {
        row.appendChild(document.createTextNode(item.label));
      }
    });
    return row;
  }

  function renderFloatCard(cardEl, trip, idx, total, opts = {}) {
    const acc = T.accentFor(trip.accent);
    cardEl.style.setProperty('--tint', acc.hex);
    const photo = opts.photo || (trip.photos && trip.photos[0]);
    const caption = opts.caption !== undefined ? opts.caption : trip.caption;
    const where = trip.stateName ? `${trip.stateName}, US` : trip.country;
    const activeDate = opts.displayDate || trip.date;
    const otherVisits = Array.isArray(opts.otherVisits)
      ? opts.otherVisits
      : (Array.isArray(trip.visits) && trip.visits.length > 1
        ? trip.visits.slice(1).map(d => ({ label: T.fmtDate(d), date: d }))
        : []);

    const canExpand = Boolean(photo && typeof opts.onExpand === 'function');
    const topCtrl = T.el('div', { className: 'fc-top-controls' },
      canExpand ? T.el('button', {
        type: 'button',
        className: 'fc-mini-btn',
        title: 'Expand photo',
        'aria-label': 'Expand photo',
        textContent: '⤢',
        onClick: (e) => { e.stopPropagation(); opts.onExpand(); },
      }) : null,
      opts.onDockToggle ? T.el('button', {
        type: 'button',
        className: 'fc-mini-btn',
        title: 'Move card corner',
        textContent: opts.isRight ? '↙' : '↘',
        onClick: (e) => { e.stopPropagation(); opts.onDockToggle(); },
      }) : null,
      opts.onClose ? T.el('button', {
        type: 'button',
        className: 'fc-mini-btn',
        title: 'Hide card',
        textContent: '×',
        onClick: (e) => { e.stopPropagation(); opts.onClose(); },
      }) : null
    );

    cardEl.replaceChildren(...[
      T.el('div', {
        className: canExpand ? 'fc-img is-zoomable' : 'fc-img',
        onClick: canExpand ? () => opts.onExpand() : null,
        title: canExpand ? 'Click to expand photo' : null,
      },
        topCtrl,
        photo ? T.el('img', {
          src: T.safePhotoSrc(photo.src),
          alt: photo.alt || trip.place,
          style: photo.objectPosition ? { objectPosition: photo.objectPosition } : null,
          loading: 'eager',
        }) : null
      ),
      T.el('div', { className: 'fc-meta' },
        T.el('span', { className: 'fc-date-chip' },
          T.el('span', { className: 'accent-micro-dot' }),
          T.fmtDate(activeDate)
        ),
        T.el('span', { textContent: T.fmtCoord(trip.lat, trip.lng) })
      ),
      T.el('h2', { textContent: trip.place }),
      T.el('div', { className: 'fc-where', textContent: where }),
      T.el('p', { className: 'fc-note', textContent: caption }),
      T.el('div', { className: 'fc-actions' },
        T.el('span', { style: { fontSize: '9.5px', color: '#999' }, textContent: `${String(idx + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}` }),
        T.el('div', { className: 'fc-stepper' },
          T.el('button', { type: 'button', className: 'mono-btn', textContent: '←', 'aria-label': 'Previous place', onClick: () => opts.onStep(idx - 1) }),
          T.el('button', { type: 'button', className: 'mono-btn', textContent: '→', 'aria-label': 'Next place', onClick: () => opts.onStep(idx + 1) })
        )
      ),
    ].filter(Boolean));
  }

  function createLightbox() {
    let activeOpts = null;
    let lastFocus = null;

    const backdrop = T.el('div', {
      className: 'photo-lightbox-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Expanded travel photo',
      hidden: true,
    });
    const dialog = T.el('div', { className: 'photo-lightbox' });
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    function close() {
      if (backdrop.hidden) return;
      backdrop.hidden = true;
      document.body.classList.remove('lightbox-open');
      activeOpts = null;
      if (lastFocus && typeof lastFocus.focus === 'function') {
        lastFocus.focus();
      }
      lastFocus = null;
    }

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });

    document.addEventListener('keydown', (e) => {
      if (backdrop.hidden || !activeOpts) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'ArrowLeft' && typeof activeOpts.onStep === 'function') {
        e.preventDefault();
        activeOpts.onStep(activeOpts.idx - 1);
      } else if (e.key === 'ArrowRight' && typeof activeOpts.onStep === 'function') {
        e.preventDefault();
        activeOpts.onStep(activeOpts.idx + 1);
      }
    });

    function open(opts) {
      if (!opts || !opts.photo) return;
      if (backdrop.hidden) lastFocus = document.activeElement;
      activeOpts = opts;
      const acc = T.accentFor(opts.accent);
      dialog.style.setProperty('--tint', acc.hex);

      const closeBtn = T.el('button', {
        type: 'button',
        className: 'mono-btn plb-close',
        'aria-label': 'Close expanded photo',
        title: 'Close (Esc)',
        textContent: '×',
        onClick: close,
      });

      const hasStep = typeof opts.onStep === 'function' && opts.total > 1;
      const headMeta = `${opts.where || ''} · ${T.fmtDate(opts.date || '')}${opts.lat !== undefined ? ` · ${T.fmtCoord(opts.lat, opts.lng)}` : ''}`;

      dialog.replaceChildren(...[
        T.el('div', { className: 'plb-head' },
          T.el('div', { className: 'plb-title-wrap' },
            T.el('span', { className: 'accent-micro-dot' }),
            T.el('strong', { className: 'plb-place', textContent: opts.place || '' }),
            T.el('span', { className: 'plb-meta', textContent: headMeta })
          ),
          T.el('div', { className: 'plb-head-actions' },
            hasStep ? T.el('span', {
              className: 'plb-count',
              textContent: `${String(opts.idx + 1).padStart(2, '0')} / ${String(opts.total).padStart(2, '0')}`,
            }) : null,
            hasStep ? T.el('button', {
              type: 'button',
              className: 'mono-btn',
              'aria-label': 'Previous photo',
              title: 'Previous (←)',
              textContent: '←',
              onClick: () => opts.onStep(opts.idx - 1),
            }) : null,
            hasStep ? T.el('button', {
              type: 'button',
              className: 'mono-btn',
              'aria-label': 'Next photo',
              title: 'Next (→)',
              textContent: '→',
              onClick: () => opts.onStep(opts.idx + 1),
            }) : null,
            closeBtn
          )
        ),
        T.el('div', { className: 'plb-stage' },
          T.el('img', {
            src: T.safePhotoSrc(opts.photo.src),
            alt: opts.photo.alt || opts.place || 'Travel photo',
            loading: 'eager',
          })
        ),
        opts.caption ? T.el('div', { className: 'plb-foot' },
          T.el('p', { className: 'plb-caption', textContent: opts.caption })
        ) : null,
      ].filter(Boolean));

      backdrop.hidden = false;
      document.body.classList.add('lightbox-open');
      closeBtn.focus();
    }

    return {
      open,
      close,
      isOpen: () => !backdrop.hidden,
    };
  }

  global.AtlasV3 = {
    loadHighResData,
    createDeskAtlas,
    renderFloatCard,
    createLightbox,
  };
})(window);
