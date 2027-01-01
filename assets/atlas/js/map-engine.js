/**
 * Lightweight offline world map helpers for the travels showcase.
 * - Natural Earth projection (Tom Patterson polynomial, zero dependencies)
 * - Orthographic globe projection with great-circle arc interpolation
 * - Ray-casting land mask for dot-matrix agar atlas
 * - Strictly safe DOM helpers (no innerHTML / outerHTML / insertAdjacentHTML)
 */
(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const DEG = Math.PI / 180;

  const ACCENTS = {
    blue:  { hex: '#4a7ba7', soft: 'rgba(104, 152, 186, 0.24)', rgb: [104, 152, 186] },
    green: { hex: '#5f8d5b', soft: 'rgba(116, 162, 112, 0.24)', rgb: [116, 162, 112] },
    amber: { hex: '#b0863c', soft: 'rgba(192, 162, 102, 0.26)', rgb: [192, 162, 102] },
    pink:  { hex: '#b06079', soft: 'rgba(196, 118, 142, 0.24)', rgb: [196, 118, 142] },
    teal:  { hex: '#3f8b87', soft: 'rgba(92, 156, 152, 0.24)',  rgb: [92, 156, 152] },
  };

  function accentFor(name) {
    return ACCENTS[name] || ACCENTS.blue;
  }

  function safeUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('../') || trimmed.startsWith('./') || trimmed.startsWith('/')) {
      return trimmed;
    }
    try {
      const u = new URL(trimmed, global.location.href);
      if (u.protocol === 'https:' && u.hostname.endsWith('instagram.com')) {
        return u.href;
      }
    } catch (_e) {
      return '';
    }
    return '';
  }

  function safePhotoSrc(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (trimmed.startsWith('../assets/') || trimmed.startsWith('assets/')) {
      return trimmed;
    }
    return '';
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'className') node.className = v;
        else if (k === 'textContent') node.textContent = v;
        else if (k === 'style' && typeof v === 'object') {
          for (const [sk, sv] of Object.entries(v)) {
            if (sk.startsWith('--')) node.style.setProperty(sk, sv);
            else node.style[sk] = sv;
          }
        } else if (k.startsWith('on') && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      if (typeof c === 'string' || typeof c === 'number') {
        node.appendChild(document.createTextNode(String(c)));
      } else {
        node.appendChild(c);
      }
    }
    return node;
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        node.setAttribute(k, String(v));
      }
    }
    return node;
  }

  function fmtCoord(lat, lng) {
    const ns = lat >= 0 ? 'N' : 'S';
    const ew = lng >= 0 ? 'E' : 'W';
    return `${Math.abs(lat).toFixed(1)}°${ns} ${Math.abs(lng).toFixed(1)}°${ew}`;
  }

  function fmtDate(dateStr) {
    if (!dateStr) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const parts = String(dateStr).split('-');
    if (parts.length === 2) {
      const idx = parseInt(parts[1], 10) - 1;
      if (idx >= 0 && idx < 12) return `${months[idx]} ${parts[0]}`;
    }
    return String(dateStr);
  }

  // Tom Patterson Natural Earth projection (D3 geoNaturalEarth1 constants)
  const NE_MAX_X = Math.PI * 0.870700;
  const NE_TOP_Y = 1.422; // ~84°N
  const NE_BOT_Y = -1.032; // ~-58°S (crops Antarctica cleanly for editorial framing)

  function rawNaturalEarth(lonDeg, latDeg) {
    const lam = lonDeg * DEG;
    const phi = Math.max(-85, Math.min(85, latDeg)) * DEG;
    const phi2 = phi * phi;
    const phi4 = phi2 * phi2;
    const x = lam * (0.870700 + phi2 * (-0.131979 + phi2 * (-0.013791 + phi4 * (0.003971 - 0.001529 * phi2))));
    const y = phi * (1.007226 + phi2 * (0.015085 + phi4 * (-0.044475 + 0.028874 * phi2 - 0.005916 * phi4)));
    return [x, y];
  }

  function createNaturalEarthProjector(width, height, opts = {}) {
    const padX = opts.padX ?? 18;
    const padY = opts.padY ?? 14;
    const cropAntarctica = opts.cropAntarctica !== false;
    const topY = NE_TOP_Y;
    const botY = cropAntarctica ? NE_BOT_Y : -1.422;
    const usableW = width - padX * 2;
    const usableH = height - padY * 2;
    const scaleX = usableW / (NE_MAX_X * 2);
    const scaleY = usableH / (topY - botY);
    const scale = Math.min(scaleX, scaleY);
    const offsetX = width * 0.5;
    const offsetY = padY + (usableH - (topY - botY) * scale) * 0.5 + topY * scale;

    return function project(lon, lat) {
      const [rx, ry] = rawNaturalEarth(lon, lat);
      return [offsetX + rx * scale, offsetY - ry * scale];
    };
  }

  function ringToPath(ring, project) {
    let d = '';
    let prevLon = null;
    let started = false;
    for (let i = 0; i < ring.length; i++) {
      const lon = ring[i][0];
      const lat = ring[i][1];
      const [x, y] = project(lon, lat);
      if (!started || (prevLon !== null && Math.abs(lon - prevLon) > 170)) {
        d += `M${x.toFixed(2)},${y.toFixed(2)}`;
        started = true;
      } else {
        d += `L${x.toFixed(2)},${y.toFixed(2)}`;
      }
      prevLon = lon;
    }
    return d;
  }

  function polyBoundsMaxLat(poly) {
    let m = -90;
    const outer = poly[0];
    for (let i = 0; i < outer.length; i++) {
      if (outer[i][1] > m) m = outer[i][1];
    }
    return m;
  }

  function polygonsToPathD(polys, project, opts = {}) {
    const cropAntarctica = opts.cropAntarctica !== false;
    const parts = [];
    for (let i = 0; i < polys.length; i++) {
      const poly = polys[i];
      if (!poly || !poly.length) continue;
      if (cropAntarctica && polyBoundsMaxLat(poly) < -59) continue;
      for (let r = 0; r < poly.length; r++) {
        const seg = ringToPath(poly[r], project);
        if (seg) parts.push(seg + 'Z');
      }
    }
    return parts.join('');
  }

  function buildGraticuleD(project, opts = {}) {
    const latMin = opts.cropAntarctica !== false ? -55 : -80;
    const latMax = 75;
    const latStep = opts.latStep || 30;
    const lonStep = opts.lonStep || 30;
    const parts = [];
    for (let lat = -60; lat <= latMax; lat += latStep) {
      if (lat < latMin) continue;
      let d = '';
      for (let lon = -180; lon <= 180; lon += 4) {
        const [x, y] = project(lon, lat);
        d += (lon === -180 ? 'M' : 'L') + `${x.toFixed(1)},${y.toFixed(1)}`;
      }
      parts.push(d);
    }
    for (let lon = -180; lon <= 180; lon += lonStep) {
      let d = '';
      let first = true;
      for (let lat = latMin; lat <= 82; lat += 3) {
        const [x, y] = project(lon, lat);
        d += (first ? 'M' : 'L') + `${x.toFixed(1)},${y.toFixed(1)}`;
        first = false;
      }
      parts.push(d);
    }
    return parts.join('');
  }

  function greatCirclePoints(lon1, lat1, lon2, lat2, steps = 40) {
    const p1 = lat1 * DEG, l1 = lon1 * DEG;
    const p2 = lat2 * DEG, l2 = lon2 * DEG;
    const x1 = Math.cos(p1) * Math.cos(l1), y1 = Math.cos(p1) * Math.sin(l1), z1 = Math.sin(p1);
    const x2 = Math.cos(p2) * Math.cos(l2), y2 = Math.cos(p2) * Math.sin(l2), z2 = Math.sin(p2);
    const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
    const omega = Math.acos(dot);
    if (omega < 1e-4) return [[lon1, lat1], [lon2, lat2]];
    const sinO = Math.sin(omega);
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = Math.sin((1 - t) * omega) / sinO;
      const b = Math.sin(t * omega) / sinO;
      const x = a * x1 + b * x2;
      const y = a * y1 + b * y2;
      const z = a * z1 + b * z2;
      const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) / DEG;
      const lon = Math.atan2(y, x) / DEG;
      out.push([lon, lat]);
    }
    return out;
  }

  // Orthographic projection centered on (centerLon, centerLat)
  function projectOrtho(lon, lat, centerLon, centerLat, cx, cy, r) {
    const lam = (lon - centerLon) * DEG;
    const phi = lat * DEG;
    const phi0 = centerLat * DEG;
    const sinPhi = Math.sin(phi), cosPhi = Math.cos(phi);
    const sinPhi0 = Math.sin(phi0), cosPhi0 = Math.cos(phi0);
    const cosLam = Math.cos(lam);
    const cosC = sinPhi0 * sinPhi + cosPhi0 * cosPhi * cosLam;
    const x = cx + r * cosPhi * Math.sin(lam);
    const y = cy - r * (cosPhi0 * sinPhi - sinPhi0 * cosPhi * cosLam);
    return { x, y, visible: cosC >= 0, cosC };
  }

  // Point-in-ring ray-casting (for agar dot-matrix generation)
  function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      if (Math.abs(xi - xj) > 170) continue;
      const intersect = ((yi > lat) !== (yj > lat)) &&
        (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInLand(lon, lat, landPolys, bboxCache) {
    for (let i = 0; i < landPolys.length; i++) {
      const bb = bboxCache[i];
      if (lon < bb.minX || lon > bb.maxX || lat < bb.minY || lat > bb.maxY) continue;
      const poly = landPolys[i];
      if (pointInRing(lon, lat, poly[0])) {
        let inHole = false;
        for (let h = 1; h < poly.length; h++) {
          if (pointInRing(lon, lat, poly[h])) {
            inHole = true;
            break;
          }
        }
        if (!inHole) return true;
      }
    }
    return false;
  }

  function computeBBoxes(landPolys) {
    return landPolys.map(poly => {
      const r = poly[0];
      let minX = 180, maxX = -180, minY = 90, maxY = -90;
      for (let i = 0; i < r.length; i++) {
        const x = r[i][0], y = r[i][1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      return { minX, maxX, minY, maxY };
    });
  }

  function createSvgMap(mapData, opts = {}) {
    const width = opts.width || 960;
    const height = opts.height || 460;
    const project = createNaturalEarthProjector(width, height, opts);
    const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: opts.className || 'world-svg',
      role: 'img',
      'aria-label': opts.ariaLabel || 'World map showing visited locations',
    });

    if (opts.showGraticule !== false) {
      svg.appendChild(svgEl('path', {
        d: buildGraticuleD(project, opts),
        class: 'map-graticule',
        fill: 'none',
        stroke: opts.graticuleStroke || 'rgba(51,51,51,0.08)',
        'stroke-width': opts.graticuleWidth || 0.75,
        'stroke-dasharray': opts.graticuleDash || '2 4',
      }));
    }

    if (opts.showCountries && mapData.countries) {
      const cGroup = svgEl('g', { class: 'map-countries' });
      for (let i = 0; i < mapData.countries.length; i++) {
        const c = mapData.countries[i];
        const d = polygonsToPathD(c.p, project, opts);
        if (!d) continue;
        cGroup.appendChild(svgEl('path', {
          d,
          fill: opts.landFill || '#eef2f5',
          stroke: opts.borderStroke || 'rgba(51,51,51,0.18)',
          'stroke-width': opts.borderWidth || 0.6,
          'stroke-linejoin': 'round',
        }));
      }
      svg.appendChild(cGroup);
    }

    if (opts.showLandOutline !== false && mapData.land) {
      svg.appendChild(svgEl('path', {
        d: polygonsToPathD(mapData.land, project, opts),
        class: 'map-land',
        fill: opts.showCountries ? 'none' : (opts.landFill || '#edf2f5'),
        stroke: opts.landStroke || 'rgba(51,51,51,0.42)',
        'stroke-width': opts.landWidth || 0.85,
        'stroke-linejoin': 'round',
      }));
    }

    const overlayGroup = svgEl('g', { class: 'map-overlays' });
    const pinGroup = svgEl('g', { class: 'map-pins' });
    svg.appendChild(overlayGroup);
    svg.appendChild(pinGroup);

    return { svg, project, overlayGroup, pinGroup, width, height };
  }

  function haversineKm(lon1, lat1, lon2, lat2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * DEG;
    const dLon = (lon2 - lon1) * DEG;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  let dataPromise = null;
  function loadData(basePrefix = '..') {
    if (!dataPromise) {
      dataPromise = Promise.all([
        fetch(`${basePrefix}/assets/data/world-110m-decoded.json`).then(r => {
          if (!r.ok) throw new Error(`Map HTTP ${r.status}`);
          return r.json();
        }),
        fetch(`${basePrefix}/assets/data/travels.json`).then(r => {
          if (!r.ok) throw new Error(`Travels HTTP ${r.status}`);
          return r.json();
        }),
      ]).then(([world, travels]) => ({
        world,
        trips: Array.isArray(travels.trips) ? travels.trips : [],
      }));
    }
    return dataPromise;
  }

  function createSharedFooter(opts = {}) {
    const socialLinks = [
      { href: 'https://twitter.com/asherichia', icon: 'fab fa-twitter', label: 'Twitter' },
      { href: 'https://bsky.app/profile/asherichia.bsky.social', icon: 'fas fa-cloud', label: 'Bluesky' },
      { href: 'https://www.linkedin.com/in/ashley-otter', icon: 'fab fa-linkedin-in', label: 'LinkedIn' },
      { href: 'https://scholar.google.co.uk/citations?hl=en&user=-ckBV9wAAAAJ', icon: 'fas fa-graduation-cap', label: 'Google Scholar' },
      { href: 'https://github.com/asherichia', icon: 'fab fa-github', label: 'GitHub' },
      { href: 'mailto:otterad@gmail.com', icon: 'fas fa-envelope', label: 'Email' },
    ];
    const container = el('div', { className: 'footer-social-container' });
    if (opts.leftLink) {
      container.appendChild(el('a', {
        href: opts.leftLink.href,
        className: 'footer-atlas-link',
        textContent: opts.leftLink.text,
      }));
    }
    for (const s of socialLinks) {
      container.appendChild(el('a', {
        href: s.href,
        target: s.href.startsWith('mailto:') ? null : '_blank',
        rel: s.href.startsWith('mailto:') ? null : 'noopener',
        className: 'footer-icon',
        'aria-label': s.label,
      }, el('i', { className: s.icon })));
    }
    return el('footer', { className: 'modern-footer' }, container);
  }

  function createSiteNav(activeLabel = 'Notes', previewRoot = '#') {
    return el('nav', { className: 'nav-container', 'aria-label': 'Site navigation' },
      el('a', { href: previewRoot, className: 'home-btn', 'aria-label': 'Home', title: 'Showcase preview (not linked to live repo)' },
        el('i', { className: 'fas fa-home' }),
        el('span', { className: 'btn-label', textContent: 'Home' })
      ),
      el('div', { className: 'nav-links' },
        el('a', { href: previewRoot, className: `nav-link${activeLabel === 'About' ? ' active' : ''}`, textContent: 'About' }),
        el('a', { href: previewRoot, className: `nav-link${activeLabel === 'Work' ? ' active' : ''}`, textContent: 'Work' }),
        el('a', { href: previewRoot, className: `nav-link${activeLabel === 'Notes' ? ' active' : ''}`, 'aria-current': activeLabel === 'Notes' ? 'page' : null, textContent: 'Notes' })
      )
    );
  }

  global.TravelMap = {
    ACCENTS,
    accentFor,
    safeUrl,
    safePhotoSrc,
    el,
    svgEl,
    fmtCoord,
    fmtDate,
    createNaturalEarthProjector,
    polygonsToPathD,
    buildGraticuleD,
    greatCirclePoints,
    projectOrtho,
    pointInLand,
    computeBBoxes,
    createSvgMap,
    haversineKm,
    loadData,
    createSharedFooter,
    createSiteNav,
  };
})(window);
