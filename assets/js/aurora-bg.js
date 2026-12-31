(function () {
  'use strict';

  /**
   * Lightweight low-resolution drifting aurora wash.
   * Renders the three soft ellipses at 192x120 (~40x fewer pixels than full-viewport
   * oversized CSS radial gradients) and lets hardware bilinear filtering smooth them.
   */
  const BACKING_WIDTH = 192;
  const BACKING_HEIGHT = 120;
  const FRAME_INTERVAL_MS = 48; // ~20 fps cap
  const BASE_COLOR = '#f7f9fc';

  const LAYER_A_PERIOD = 28000;
  const LAYER_B_PERIOD = 34000;
  const LAYER_SCALE = 1.44; // Matches previous inset: -22% coverage
  const LAYER_OFFSET = -0.22;

  function toViewportCenter(px, py) {
    return {
      x: LAYER_OFFSET + px * LAYER_SCALE,
      y: LAYER_OFFSET + py * LAYER_SCALE,
    };
  }

  // Matches previous CSS radial-gradient ellipses (size * insetScale * 0.65 stop)
  const LAYER_A_ELLIPSES = [
    {
      ...toViewportCenter(0.20, 0.22),
      rx: 0.52 * LAYER_SCALE * 0.65,
      ry: 0.46 * LAYER_SCALE * 0.65,
      r: 156, g: 204, b: 248, a: 0.28,
    },
    {
      ...toViewportCenter(0.46, 0.84),
      rx: 0.50 * LAYER_SCALE * 0.65,
      ry: 0.44 * LAYER_SCALE * 0.65,
      r: 162, g: 226, b: 190, a: 0.26,
    },
  ];

  const LAYER_B_ELLIPSES = [
    {
      ...toViewportCenter(0.84, 0.30),
      rx: 0.50 * LAYER_SCALE * 0.65,
      ry: 0.46 * LAYER_SCALE * 0.65,
      r: 246, g: 168, b: 174, a: 0.26,
    },
  ];

  function easeInOutSine(t) {
    return -(Math.cos(Math.PI * t) - 1) * 0.5;
  }

  function pingPong(elapsedMs, periodMs) {
    const cycle = (elapsedMs % (periodMs * 2)) / periodMs;
    return cycle <= 1 ? cycle : 2 - cycle;
  }

  function interp3(u, v0, v1, v2) {
    if (u <= 0.5) {
      return v0 + (v1 - v0) * easeInOutSine(u * 2);
    }
    return v1 + (v2 - v1) * easeInOutSine((u - 0.5) * 2);
  }

  function drawEllipse(ctx, cx, cy, rx, ry, r, g, b, a) {
    ctx.save();
    ctx.translate(cx * BACKING_WIDTH, cy * BACKING_HEIGHT);
    ctx.scale(rx * BACKING_WIDTH, ry * BACKING_HEIGHT);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0.0,  `rgba(${r},${g},${b},${a})`);
    grad.addColorStop(0.35, `rgba(${r},${g},${b},${(a * 0.62).toFixed(4)})`);
    grad.addColorStop(0.65, `rgba(${r},${g},${b},${(a * 0.24).toFixed(4)})`);
    grad.addColorStop(0.85, `rgba(${r},${g},${b},${(a * 0.06).toFixed(4)})`);
    grad.addColorStop(1.0,  `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawLayer(ctx, ellipses, txFrac, tyFrac, scale) {
    const tx = txFrac * LAYER_SCALE;
    const ty = tyFrac * LAYER_SCALE;
    for (let i = 0; i < ellipses.length; i++) {
      const e = ellipses[i];
      const cx = 0.5 + (e.x - 0.5) * scale + tx;
      const cy = 0.5 + (e.y - 0.5) * scale + ty;
      drawEllipse(ctx, cx, cy, e.rx * scale, e.ry * scale, e.r, e.g, e.b, e.a);
    }
  }

  function initAuroraBg() {
    if (typeof window.__auroraBgCleanup === 'function') {
      window.__auroraBgCleanup();
    }

    let canvas = document.getElementById('aurora-canvas');
    if (!canvas) {
      if (!document.body) return;
      canvas = document.createElement('canvas');
      canvas.id = 'aurora-canvas';
      canvas.className = 'aurora-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      document.body.insertBefore(canvas, document.body.firstChild);
    }

    canvas.width = BACKING_WIDTH;
    canvas.height = BACKING_HEIGHT;
    const ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    let reducedMotion = motionQuery ? motionQuery.matches : false;
    let rafId = null;
    let startTime = performance.now();
    let lastDrawTime = -Infinity;
    let stopped = false;

    function render(elapsedMs) {
      ctx.fillStyle = BASE_COLOR;
      ctx.fillRect(0, 0, BACKING_WIDTH, BACKING_HEIGHT);

      const uA = pingPong(elapsedMs, LAYER_A_PERIOD);
      const txA = interp3(uA, 0, 0.06, -0.04);
      const tyA = interp3(uA, 0, 0.04, 0.06);
      const sA = interp3(uA, 1.0, 1.05, 0.97);
      drawLayer(ctx, LAYER_A_ELLIPSES, txA, tyA, sA);

      const uB = pingPong(elapsedMs, LAYER_B_PERIOD);
      const txB = interp3(uB, 0, -0.05, 0.05);
      const tyB = interp3(uB, 0, -0.05, -0.03);
      const sB = interp3(uB, 1.02, 0.96, 1.04);
      drawLayer(ctx, LAYER_B_ELLIPSES, txB, tyB, sB);
    }

    function cancelLoop() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function tick(now) {
      if (stopped || reducedMotion) {
        rafId = null;
        return;
      }
      if (now - lastDrawTime >= FRAME_INTERVAL_MS) {
        lastDrawTime = now;
        render(Math.max(0, now - startTime));
      }
      rafId = requestAnimationFrame(tick);
    }

    function startLoop(skipImmediate) {
      cancelLoop();
      if (stopped || reducedMotion) return;
      lastDrawTime = skipImmediate ? startTime : -Infinity;
      rafId = requestAnimationFrame(tick);
    }

    function onMotionChange(e) {
      reducedMotion = Boolean(e.matches);
      if (reducedMotion) {
        cancelLoop();
        render(0);
      } else {
        startTime = performance.now();
        startLoop(false);
      }
    }

    function onPageHide() {
      stopped = true;
      cancelLoop();
    }

    function onPageShow(e) {
      if (e && e.persisted) {
        stopped = false;
        if (reducedMotion) {
          render(0);
        } else {
          startLoop(false);
        }
      }
    }

    if (motionQuery) {
      if (typeof motionQuery.addEventListener === 'function') {
        motionQuery.addEventListener('change', onMotionChange);
      } else if (typeof motionQuery.addListener === 'function') {
        motionQuery.addListener(onMotionChange);
      }
    }

    window.addEventListener('pagehide', onPageHide, { passive: true });
    window.addEventListener('pageshow', onPageShow, { passive: true });

    render(0);
    if (!reducedMotion) {
      startLoop(true);
    }

    window.__auroraBgCleanup = function () {
      stopped = true;
      cancelLoop();
      if (motionQuery) {
        if (typeof motionQuery.removeEventListener === 'function') {
          motionQuery.removeEventListener('change', onMotionChange);
        } else if (typeof motionQuery.removeListener === 'function') {
          motionQuery.removeListener(onMotionChange);
        }
      }
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.__auroraBgCleanup = null;
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAuroraBg, { once: true });
  } else {
    initAuroraBg();
  }
})();
