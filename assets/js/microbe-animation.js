/**
 * Colony Ecosystem v2 — Microbe Lab Variant 04
 * A serene, uncluttered micro-ecosystem:
 * - One hero phagocyte (~0.85x baseline scale) with aligned mouth-only 2-stage phagocytosis,
 *   zero flank target deflection, zero snap/pop handoff into the phagosome, and calm
 *   velocity/rotation damping while cradling a food dot
 * - Three dainty wandering flagellates/monads (muted amber, teal, slate-blue) that drift
 *   peacefully around the hero with gentle separation and obstacle avoidance (never steal food)
 * - Strictly event-cached obstacle rects (init / resize / scroll / refreshObstacles — zero
 *   timer polling, zero per-frame getBoundingClientRect), pre-allocated contour arrays,
 *   zero shadowBlur, mouse-only pointermove, open-space click nutrient clusters + soft ripples,
 *   live prefers-reduced-motion support, and full destroy() cleanup.
 */
(function () {
  'use strict';

  function initColonyEcosystem(options = {}) {
    const canvas = document.getElementById('canvas');
    if (!canvas) {
      console.warn('Canvas element with id "canvas" not found');
      return null;
    }

    if (typeof canvas._microbeCleanup === 'function') {
      canvas._microbeCleanup();
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      console.warn('Unable to acquire 2D canvas context');
      return null;
    }

    const reducedMotionQuery = window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    let reducedMotion = reducedMotionQuery ? reducedMotionQuery.matches : false;

    function onReducedMotionChange(e) {
      reducedMotion = !!e.matches;
    }

    if (reducedMotionQuery) {
      if (typeof reducedMotionQuery.addEventListener === 'function') {
        reducedMotionQuery.addEventListener('change', onReducedMotionChange);
      } else if (typeof reducedMotionQuery.addListener === 'function') {
        reducedMotionQuery.addListener(onReducedMotionChange);
      }
    }

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    const rawSelectors = options.obstacleSelectors !== undefined
      ? options.obstacleSelectors
      : ['.header-section', '.post-card', '.blog-article', '.bio-box'];
    const obstacleSelectors = Array.isArray(rawSelectors)
      ? rawSelectors
      : String(rawSelectors).split(',');

    const baseScale = options.microbeScale !== undefined
      ? options.microbeScale
      : (window.innerWidth < 768 ? 0.48 : 0.64);

    const config = {
      foodParticleCount: options.foodParticleCount !== undefined
        ? options.foodParticleCount
        : 62,
      backgroundFoodCount: options.backgroundFoodCount !== undefined
        ? options.backgroundFoodCount
        : 46,
      obstacleSelectors,
      microbeSpawnX: options.microbeSpawnX !== undefined ? options.microbeSpawnX : 0.24,
      microbeSpawnY: options.microbeSpawnY !== undefined ? options.microbeSpawnY : 0.48,
      baseScale,
    };

    const HS = config.baseScale * 0.85; // Hero phagocyte (~0.85x baseline)
    const CS = config.baseScale;        // Companion scale reference

    const MAX_CLUSTER_FOOD = 24;
    const MAX_CLUSTERS = 3;
    const MAX_RIPPLES = 14;

    // Strictly event-driven obstacle cache (init, resize, scroll, refreshObstacles)
    let cachedObstacles = [];
    let obstaclesDirty = true;

    function markObstaclesDirty() {
      obstaclesDirty = true;
    }

    function getObstacles(force = false) {
      if (force || obstaclesDirty) {
        const next = [];
        for (let s = 0; s < config.obstacleSelectors.length; s++) {
          const trimmed = String(config.obstacleSelectors[s]).trim();
          if (!trimmed) continue;
          const els = document.querySelectorAll(trimmed);
          for (let j = 0; j < els.length; j++) {
            const rect = els[j].getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              next.push({
                x: rect.left,
                y: rect.top,
                width: rect.width,
                height: rect.height,
              });
            }
          }
        }
        cachedObstacles = next;
        obstaclesDirty = false;
      }
      return cachedObstacles;
    }

    function resizeCanvas() {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      markObstaclesDirty();
    }
    resizeCanvas();

    // Math & curve helpers
    function clamp(val, min, max) {
      return val < min ? min : (val > max ? max : val);
    }

    function normalizeAngle(a) {
      while (a > Math.PI) a -= Math.PI * 2;
      while (a < -Math.PI) a += Math.PI * 2;
      return a;
    }

    function easeOutCubic(t) {
      return 1 - Math.pow(1 - t, 3);
    }

    function easeInOutSine(t) {
      return -(Math.cos(Math.PI * t) - 1) / 2;
    }

    function traceSmoothClosedPath(points) {
      const n = points.length;
      if (n < 3) return;
      ctx.beginPath();
      ctx.moveTo((points[n - 1].x + points[0].x) * 0.5, (points[n - 1].y + points[0].y) * 0.5);
      for (let i = 0; i < n; i++) {
        const p = points[i];
        const next = points[(i + 1) % n];
        ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) * 0.5, (p.y + next.y) * 0.5);
      }
      ctx.closePath();
    }

    function isInsideObstacle(x, y, obstacles, padding = 20) {
      for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        if (
          x > obs.x - padding &&
          x < obs.x + obs.width + padding &&
          y > obs.y - padding &&
          y < obs.y + obs.height + padding
        ) {
          return true;
        }
      }
      return false;
    }

    // Soft curved repulsion + tangential slide around cached obstacle rects
    function computeObstacleAvoidance(x, y, vx, vy, radius, margin, obstacles) {
      let fx = 0;
      let fy = 0;
      let pushX = 0;
      let pushY = 0;
      const safeDist = radius + margin;

      for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        const left = obs.x;
        const right = obs.x + obs.width;
        const top = obs.y;
        const bottom = obs.y + obs.height;

        const closestX = clamp(x, left, right);
        const closestY = clamp(y, top, bottom);
        const dx = x - closestX;
        const dy = y - closestY;
        const dist = Math.hypot(dx, dy);

        if (dist < 0.001) {
          const dLeft = x - left;
          const dRight = right - x;
          const dTop = y - top;
          const dBottom = bottom - y;
          const minEdge = Math.min(dLeft, dRight, dTop, dBottom);
          const nx = minEdge === dLeft ? -1 : (minEdge === dRight ? 1 : 0);
          const ny = minEdge === dTop ? -1 : (minEdge === dBottom ? 1 : 0);
          const depth = minEdge + radius * 0.65;
          fx += nx * 0.45;
          fy += ny * 0.45;
          pushX += nx * Math.min(depth * 0.14, 3.0);
          pushY += ny * Math.min(depth * 0.14, 3.0);
        } else if (dist < safeDist) {
          const nx = dx / dist;
          const ny = dy / dist;
          const t = 1 - dist / safeDist;
          const strength = t * t;
          fx += nx * strength * 0.24;
          fy += ny * strength * 0.24;

          const tx = -ny;
          const ty = nx;
          const tangSign = (vx * tx + vy * ty) >= 0 ? 1 : -1;
          fx += tx * tangSign * strength * 0.10;
          fy += ty * tangSign * strength * 0.10;

          if (dist < radius * 0.85) {
            const overlap = radius * 0.85 - dist;
            pushX += nx * Math.min(overlap * 0.18, 2.2);
            pushY += ny * Math.min(overlap * 0.18, 2.2);
          }
        }
      }

      return { fx, fy, pushX, pushY };
    }

    function pickOpenPoint(obstacles, pad, marginFromEdge = 64, avoidX = null, avoidY = null, minAvoidDist = 0) {
      const m = clamp(marginFromEdge, 24, Math.min(width, height) * 0.28);
      for (let tries = 0; tries < 50; tries++) {
        const px = m + Math.random() * Math.max(40, width - m * 2);
        const py = m + Math.random() * Math.max(40, height - m * 2);
        if (isInsideObstacle(px, py, obstacles, pad)) continue;
        if (avoidX !== null && avoidY !== null && Math.hypot(px - avoidX, py - avoidY) < minAvoidDist) {
          continue;
        }
        return { x: px, y: py };
      }
      return {
        x: m + Math.random() * Math.max(40, width - m * 2),
        y: m + Math.random() * Math.max(40, height - m * 2),
      };
    }

    // Muted site palette
    const ACCENTS = {
      pink:  { r: 196, g: 118, b: 142, a: 0.84 },
      blue:  { r: 104, g: 152, b: 186, a: 0.84 },
      amber: { r: 192, g: 162, b: 102, a: 0.84 },
      green: { r: 116, g: 162, b: 112, a: 0.84 },
      teal:  { r: 92,  g: 156, b: 152, a: 0.84 },
    };
    const foodPalette = [
      ACCENTS.pink,
      ACCENTS.blue,
      ACCENTS.amber,
      ACCENTS.green,
      ACCENTS.teal,
    ];

    function drawFoodDot(x, y, size, rgb, hollow, opacityMultiplier) {
      const alpha = clamp(rgb.a * opacityMultiplier, 0, 1);
      if (alpha <= 0.01) return;
      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      if (hollow) {
        ctx.strokeStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
        ctx.lineWidth = 1.7;
        ctx.stroke();
      } else {
        ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(0,0,0,${0.18 * opacityMultiplier})`;
        ctx.lineWidth = 0.85;
        ctx.stroke();
      }
    }

    // Ambient background specks for subtle depth
    class BackgroundFoodParticle {
      constructor() {
        this.baseX = Math.random() * width;
        this.baseY = Math.random() * height;
        this.x = this.baseX;
        this.y = this.baseY;
        this.size = 2.0 + Math.random() * 2.4;
        this.rgb = foodPalette[Math.floor(Math.random() * foodPalette.length)];
        this.hollow = Math.random() < 0.55;
        this.targetOpacity = 0.12 + Math.random() * 0.2;
        this.fadeOpacity = 0;
        this.driftPhaseX = Math.random() * Math.PI * 2;
        this.driftPhaseY = Math.random() * Math.PI * 2;
        this.driftSpeedX = 0.15 + Math.random() * 0.16;
        this.driftSpeedY = 0.13 + Math.random() * 0.14;
        this.driftAmp = 2.0 + Math.random() * 2.4;
      }

      update(timeSec, deltaTime) {
        if (this.fadeOpacity < this.targetOpacity) {
          this.fadeOpacity = Math.min(this.fadeOpacity + 0.008 * deltaTime, this.targetOpacity);
        }
        if (!reducedMotion) {
          this.x = this.baseX + Math.sin(timeSec * this.driftSpeedX + this.driftPhaseX) * this.driftAmp;
          this.y = this.baseY + Math.cos(timeSec * this.driftSpeedY + this.driftPhaseY) * this.driftAmp;
        }
        if (this.baseX > width + 10) this.baseX = Math.random() * width;
        if (this.baseY > height + 10) this.baseY = Math.random() * height;
      }

      draw() {
        const rgb = this.rgb;
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
        if (this.hollow) {
          ctx.strokeStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${this.fadeOpacity})`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${this.fadeOpacity})`;
          ctx.fill();
        }
      }
    }

    // Edible nutrient particle (ambient or dropped by click cluster)
    class FoodParticle {
      constructor(customX, customY, rgb, isClusterFood = false) {
        this.baseX = customX !== undefined ? customX : Math.random() * width;
        this.baseY = customY !== undefined ? customY : Math.random() * height;
        this.x = this.baseX;
        this.y = this.baseY;
        this.vx = 0;
        this.vy = 0;
        this.size = (isClusterFood ? 2.6 : 2.1) + Math.random() * 1.9;
        this.rgb = rgb || foodPalette[Math.floor(Math.random() * foodPalette.length)];
        this.hollow = Math.random() < (isClusterFood ? 0.35 : 0.5);
        this.eaten = false;
        this.engulfing = false;
        this.engulfScale = 1;
        this.localX = 0;
        this.localY = 0;
        this.fadeOpacity = isClusterFood ? 0.25 : 0;
        this.isClusterFood = isClusterFood;
        this.age = 0;
        this.maxAge = isClusterFood ? 1350 : Infinity;
        this.driftPhaseX = Math.random() * Math.PI * 2;
        this.driftPhaseY = Math.random() * Math.PI * 2;
        this.driftSpeedX = 0.22 + Math.random() * 0.22;
        this.driftSpeedY = 0.18 + Math.random() * 0.2;
        this.driftAmp = (isClusterFood ? 1.8 : 2.5) + Math.random() * 2.8;
      }

      update(timeSec, deltaTime) {
        this.age += deltaTime;
        if (this.engulfing || this.eaten) return;

        if (this.isClusterFood && this.age > this.maxAge - 160) {
          this.fadeOpacity = Math.max(0, (this.maxAge - this.age) / 160);
          if (this.age >= this.maxAge) {
            this.eaten = true;
            return;
          }
        } else if (this.fadeOpacity < 1.0) {
          this.fadeOpacity = Math.min(this.fadeOpacity + 0.024 * deltaTime, 1.0);
        }

        if (Math.abs(this.vx) > 0.005 || Math.abs(this.vy) > 0.005) {
          this.baseX += this.vx * deltaTime;
          this.baseY += this.vy * deltaTime;
          const drag = Math.pow(0.91, deltaTime);
          this.vx *= drag;
          this.vy *= drag;
        }
        if (!reducedMotion) {
          this.x = this.baseX + Math.sin(timeSec * this.driftSpeedX + this.driftPhaseX) * this.driftAmp;
          this.y = this.baseY + Math.cos(timeSec * this.driftSpeedY + this.driftPhaseY) * this.driftAmp;
        } else {
          this.x = this.baseX;
          this.y = this.baseY;
        }

        if (this.baseX > width + 10) this.baseX = Math.random() * width;
        if (this.baseY > height + 10) this.baseY = Math.random() * height;
        if (this.baseX < -10) this.baseX = Math.random() * width;
        if (this.baseY < -10) this.baseY = Math.random() * height;
      }

      draw() {
        if (this.eaten || this.engulfing) return;
        drawFoodDot(this.x, this.y, this.size, this.rgb, this.hollow, this.fadeOpacity);
      }
    }

    // Soft expanding ripple rings for click nutrient clusters
    const ripples = [];
    function spawnRipple(x, y, maxRadius, rgb, startAlpha, speed, lineWidth, delay = 0) {
      if (ripples.length >= MAX_RIPPLES) ripples.shift();
      ripples.push({ x, y, r: 4, maxRadius, rgb, startAlpha, speed, lineWidth, delay });
    }

    function updateAndDrawRipples(deltaTime) {
      const rate = reducedMotion ? 0.55 : 1.0;
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        if (rp.delay > 0) {
          rp.delay -= deltaTime;
          continue;
        }
        rp.r += rp.speed * rate * deltaTime;
        const frac = clamp(rp.r / rp.maxRadius, 0, 1);
        const alpha = rp.startAlpha * (1 - easeOutCubic(frac));
        if (frac >= 1 || alpha <= 0.004) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${rp.rgb.r},${rp.rgb.g},${rp.rgb.b},${alpha})`;
        ctx.lineWidth = rp.lineWidth;
        ctx.stroke();
      }
    }

    const nutrientClusters = [];
    function getStrongestCluster(x, y, maxRange) {
      let best = null;
      let bestScore = -Infinity;
      for (let i = 0; i < nutrientClusters.length; i++) {
        const c = nutrientClusters[i];
        const dist = Math.hypot(c.x - x, c.y - y);
        if (dist > maxRange) continue;
        const strength = c.life / c.maxLife;
        const score = strength * 260 - dist;
        if (score > bestScore) {
          bestScore = score;
          best = { cluster: c, dist, strength };
        }
      }
      return best;
    }

    // Serene hero phagocyte (~0.85x baseline) with dead-center 2-stage phagocytosis
    class HeroPhagocyte {
      constructor(obstacles) {
        const desiredX = width * config.microbeSpawnX;
        const desiredY = height * config.microbeSpawnY;
        if (isInsideObstacle(desiredX, desiredY, obstacles, 36 * HS)) {
          const safe = pickOpenPoint(obstacles, 42 * HS, 90);
          this.x = safe.x;
          this.y = safe.y;
        } else {
          this.x = desiredX;
          this.y = desiredY;
        }
        this.width = 142 * HS;
        this.height = 82 * HS;
        this.rx = this.width / 2;
        this.ry = this.height / 2;
        this.bodyRadius = (this.rx + this.ry) * 0.5;
        this.targetX = this.x;
        this.targetY = this.y;
        this.velocityX = 0;
        this.velocityY = 0;
        this.angle = 0;
        this.angularVelocity = 0;
        this.time = 0;
        this.currentTarget = null;
        this.ignoredTarget = null;
        this.ignoredTimer = 0;
        this.targetPursuitTime = 0;
        this.wanderCooldown = 0;
        this.bites = [];

        this.phagosome = {
          x: -31 * HS,
          y: 0,
          radius: 19.5 * HS,
          pulse: 0,
          pulseVel: 0,
          particles: [],
        };

        // Pre-allocated contour buffers eliminate per-frame object churn (96 verts for silky lips/cup)
        this.membraneCount = 96;
        this.membranePoints = Array.from({ length: this.membraneCount }, () => ({ x: 0, y: 0 }));
        this.phagoCount = 24;
        this.phagoPoints = Array.from({ length: this.phagoCount }, () => ({ x: 0, y: 0 }));

        this.flagella = [];
        const numFlagella = 4;
        const arcSpread = Math.PI * 0.42;
        for (let i = 0; i < numFlagella; i++) {
          const baseAngle = Math.PI + (i / (numFlagella - 1) - 0.5) * arcSpread;
          const segments = 10;
          this.flagella.push({
            angle: baseAngle + (Math.random() - 0.5) * 0.08,
            length: (24 + Math.random() * 10) * HS,
            phase: Math.random() * Math.PI * 2,
            speed: 0.095 + Math.random() * 0.035,
            amp: (3.1 + Math.random() * 1.3) * HS,
            pts: Array.from({ length: segments + 1 }, () => ({ x: 0, y: 0 })),
          });
        }

        this.cytoplasmicDots = [];
        for (let i = 0; i < 16; i++) {
          let dotX = 0;
          let dotY = 0;
          for (let tries = 0; tries < 50; tries++) {
            const a = Math.random() * Math.PI * 2;
            const rX = (0.18 + Math.random() * 0.64) * (this.rx - 10 * HS);
            const rY = (0.18 + Math.random() * 0.64) * (this.ry - 10 * HS);
            dotX = Math.cos(a) * rX;
            dotY = Math.sin(a) * rY;
            const dPhago = Math.hypot(dotX - this.phagosome.x, dotY - this.phagosome.y);
            const inMouth = dotX > this.rx - 28 * HS && Math.abs(dotY) < 19 * HS;
            if (dPhago > this.phagosome.radius + 7 * HS && !inMouth) break;
          }
          this.cytoplasmicDots.push({
            baseX: dotX,
            baseY: dotY,
            x: dotX,
            y: dotY,
            size: (0.95 + Math.random() * 1.3) * HS,
            phaseX: Math.random() * Math.PI * 2,
            phaseY: Math.random() * Math.PI * 2,
            speed: 0.45 + Math.random() * 0.55,
            drift: (0.95 + Math.random() * 1.3) * HS,
          });
        }
      }

      toLocal(wx, wy) {
        const dx = wx - this.x;
        const dy = wy - this.y;
        const c = Math.cos(-this.angle);
        const s = Math.sin(-this.angle);
        return { x: dx * c - dy * s, y: dx * s + dy * c };
      }

      // Tight dead-center mouth zone so food is only captured squarely between the lips
      canEat(food) {
        if (food.eaten || food.engulfing) return false;
        const local = this.toLocal(food.x, food.y);
        return (
          local.x >= this.rx * 0.88 &&
          local.x <= this.rx + 9 * HS &&
          Math.abs(local.y) <= this.ry * 0.14
        );
      }

      findNearestFood(foodParticles, obstacles) {
        let nearest = null;
        let minScore = Infinity;
        for (let i = 0; i < foodParticles.length; i++) {
          const food = foodParticles[i];
          if (food.eaten || food.engulfing || food === this.ignoredTarget) continue;
          if (isInsideObstacle(food.x, food.y, obstacles, 24)) continue;
          const dx = food.x - this.x;
          const dy = food.y - this.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 440) continue;
          const angleErr = Math.abs(normalizeAngle(Math.atan2(dy, dx) - this.angle));
          const clusterBonus = food.isClusterFood ? -100 : 0;
          const score = dist + angleErr * 90 + clusterBonus;
          if (score < minScore) {
            minScore = score;
            nearest = food;
          }
        }
        return nearest;
      }

      startBite(food) {
        const local = this.toLocal(food.x, food.y);
        food.engulfing = true;
        food.localX = local.x;
        food.localY = local.y;
        food.engulfScale = 1;

        const destAngle = Math.random() * Math.PI * 2;
        const destR = Math.sqrt(Math.random()) * this.phagosome.radius * 0.56;

        // Size mouth aperture dynamically to the food's outer radius (wide U-shaped chalice even for max hollow ring)
        const outerR = food.size + (food.hollow ? 1.5 : 0.8);
        const mouthSpan = clamp((outerR * 2.5 + 5.5 * HS) / this.ry, 0.56, 0.90);
        const armReach = outerR * 2.5 + 5.5 * HS;
        const cupDepth = outerR * 2.15 + 4.5 * HS;

        // Exact live local start coordinates prevent any initial jump/snap
        this.bites.push({
          food,
          progress: 0,
          duration: 64, // ~1.07s serene 3-phase reach -> pinch/tuck -> swallow
          localStartX: local.x,
          localStartY: local.y,
          destX: Math.cos(destAngle) * destR,
          destY: Math.sin(destAngle) * destR,
          outerR,
          mouthSpan,
          armReach,
          cupDepth,
        });

        this.currentTarget = null;
        this.targetPursuitTime = 0;
      }

      // Gently glide non-target food around flanks while never deflecting target or mouth cone
      deflectSideFood(foodParticles, deltaTime) {
        const cosA = Math.cos(this.angle);
        const sinA = Math.sin(this.angle);
        const pad = 7 * HS;

        for (let i = 0; i < foodParticles.length; i++) {
          const food = foodParticles[i];
          if (food.eaten || food.engulfing || food === this.currentTarget) continue;

          const local = this.toLocal(food.x, food.y);
          // Protect a generous forward mouth cone so approaching food is never pushed away
          if (local.x > this.rx * 0.65 && Math.abs(local.y) < this.ry * 0.65) continue;

          const ex = local.x / (this.rx + pad);
          const ey = local.y / (this.ry + pad);
          const normDist = Math.hypot(ex, ey);
          if (normDist < 1.0) {
            const safeDist = Math.max(normDist, 0.05);
            const pushFrac = (1.0 - safeDist) * 0.45 * Math.min(deltaTime, 1.5);
            const pushLocalX = (ex / safeDist) * (this.rx + pad) * pushFrac;
            const pushLocalY = (ey / safeDist) * (this.ry + pad) * pushFrac;
            const worldPushX = pushLocalX * cosA - pushLocalY * sinA;
            const worldPushY = pushLocalX * sinA + pushLocalY * cosA;
            food.baseX += worldPushX;
            food.baseY += worldPushY;
            food.x += worldPushX;
            food.y += worldPushY;
          }
        }
      }

      update(foodParticles, flagellates, obstacles, now, deltaTime) {
        const speedScale = reducedMotion ? 0.3 : 1.0;
        const dt = deltaTime * speedScale;
        this.time += dt * 0.023;

        if (this.ignoredTimer > 0) {
          this.ignoredTimer -= dt;
          if (this.ignoredTimer <= 0) this.ignoredTarget = null;
        }

        const activelyEngulfing = this.bites.length > 0;
        const wrapping = activelyEngulfing && this.bites[0].progress < 0.52;
        const clusterInfo = !reducedMotion ? getStrongestCluster(this.x, this.y, 560) : null;
        const mouseStillActive = !reducedMotion &&
          mouseActive &&
          mouseX !== null &&
          mouseY !== null &&
          (now - mouseLastMoved) < 1200;

        let lookX = this.targetX;
        let lookY = this.targetY;
        let finalAlignSlowdown = false;

        if (clusterInfo && clusterInfo.dist > 34 && !activelyEngulfing) {
          this.targetX = clusterInfo.cluster.x;
          this.targetY = clusterInfo.cluster.y;
          lookX = this.targetX;
          lookY = this.targetY;
          for (let i = 0; i < foodParticles.length; i++) {
            if (this.canEat(foodParticles[i])) {
              this.startBite(foodParticles[i]);
              break;
            }
          }
        } else if (mouseStillActive) {
          this.targetX = mouseX;
          this.targetY = mouseY;
          lookX = mouseX;
          lookY = mouseY;
          this.currentTarget = null;
          this.targetPursuitTime = 0;
          if (!activelyEngulfing) {
            for (let i = 0; i < foodParticles.length; i++) {
              if (this.canEat(foodParticles[i])) {
                this.startBite(foodParticles[i]);
                break;
              }
            }
          }
        } else {
          if (
            this.currentTarget &&
            (this.currentTarget.eaten ||
              this.currentTarget.engulfing ||
              Math.hypot(this.currentTarget.x - this.x, this.currentTarget.y - this.y) > 480 ||
              isInsideObstacle(this.currentTarget.x, this.currentTarget.y, obstacles, 20))
          ) {
            this.currentTarget = null;
            this.targetPursuitTime = 0;
          }

          if (!this.currentTarget && !activelyEngulfing) {
            this.currentTarget = this.findNearestFood(foodParticles, obstacles);
            this.targetPursuitTime = 0;
          }

          if (this.currentTarget) {
            const food = this.currentTarget;
            this.targetPursuitTime += dt;
            lookX = food.x;
            lookY = food.y;

            const dx = food.x - this.x;
            const dy = food.y - this.y;
            const dist = Math.hypot(dx, dy);
            const angErr = Math.abs(normalizeAngle(Math.atan2(dy, dx) - this.angle));

            if (!activelyEngulfing && this.canEat(food) && angErr <= 0.20) {
              this.startBite(food);
            } else if (dist < this.rx + 52 * HS) {
              // Smoothly hold standoff and finish rotating dead-center onto the dot
              finalAlignSlowdown = true;
              if (angErr > 0.12) {
                const backX = dx / Math.max(dist, 1);
                const backY = dy / Math.max(dist, 1);
                this.targetX = food.x - backX * (this.rx + 28 * HS);
                this.targetY = food.y - backY * (this.rx + 28 * HS);
              } else {
                this.targetX = food.x;
                this.targetY = food.y;
              }
            } else {
              this.targetX = food.x;
              this.targetY = food.y;
            }

            if (this.targetPursuitTime > 280) {
              this.ignoredTarget = food;
              this.ignoredTimer = 180;
              this.currentTarget = null;
              this.targetPursuitTime = 0;
            }
          } else if (!activelyEngulfing) {
            this.wanderCooldown -= dt;
            if (this.wanderCooldown <= 0 || Math.hypot(this.targetX - this.x, this.targetY - this.y) < 55) {
              const nextPt = pickOpenPoint(obstacles, 42 * HS, 84);
              this.targetX = nextPt.x;
              this.targetY = nextPt.y;
              this.wanderCooldown = 190 + Math.random() * 150;
            }
            lookX = this.targetX;
            lookY = this.targetY;
          }
        }

        // Smooth steering with calm arrival slowdown & steady wrap cradle
        const toX = this.targetX - this.x;
        const toY = this.targetY - this.y;
        const distToTarget = Math.hypot(toX, toY);
        const maxSpeed = wrapping ? 0.45
          : activelyEngulfing ? 1.05
          : finalAlignSlowdown ? 0.92
          : (mouseStillActive ? 2.1 : 1.7);
        const arrivalRadius = 115;
        const desiredSpeed = distToTarget > 6
          ? maxSpeed * Math.min(1, distToTarget / arrivalRadius)
          : 0;

        if (!wrapping && distToTarget > 0.001) {
          const desiredVx = (toX / distToTarget) * desiredSpeed;
          const desiredVy = (toY / distToTarget) * desiredSpeed;
          const steerGain = activelyEngulfing ? 0.018 : (finalAlignSlowdown ? 0.05 : 0.04);
          this.velocityX += (desiredVx - this.velocityX) * steerGain * dt;
          this.velocityY += (desiredVy - this.velocityY) * steerGain * dt;
        }

        // Very subtle reciprocal separation from wandering flagellates
        for (let i = 0; i < flagellates.length; i++) {
          const c = flagellates[i];
          const dx = this.x - c.x;
          const dy = this.y - c.y;
          const d = Math.hypot(dx, dy);
          const minSep = this.bodyRadius + c.radius + 26 * CS;
          if (d > 0.001 && d < minSep) {
            const frac = (minSep - d) / minSep;
            this.velocityX += (dx / d) * frac * 0.012 * dt;
            this.velocityY += (dy / d) * frac * 0.012 * dt;
          }
        }

        const obsForce = computeObstacleAvoidance(
          this.x,
          this.y,
          this.velocityX,
          this.velocityY,
          this.bodyRadius,
          34 * HS,
          obstacles
        );
        this.velocityX += obsForce.fx * dt;
        this.velocityY += obsForce.fy * dt;
        this.x += obsForce.pushX * dt;
        this.y += obsForce.pushY * dt;

        // Soft viewport boundary push
        const edgePad = 64 * HS;
        if (this.x < edgePad) this.velocityX += (edgePad - this.x) * 0.006 * dt;
        if (this.x > width - edgePad) this.velocityX -= (this.x - (width - edgePad)) * 0.006 * dt;
        if (this.y < edgePad) this.velocityY += (edgePad - this.y) * 0.006 * dt;
        if (this.y > height - edgePad) this.velocityY -= (this.y - (height - edgePad)) * 0.006 * dt;

        const damping = Math.pow(wrapping ? 0.84 : 0.94, dt);
        this.velocityX *= damping;
        this.velocityY *= damping;

        const curSpeed = Math.hypot(this.velocityX, this.velocityY);
        if (curSpeed > maxSpeed) {
          const ratio = maxSpeed / curSpeed;
          this.velocityX *= ratio;
          this.velocityY *= ratio;
        }

        this.x += this.velocityX * dt;
        this.y += this.velocityY * dt;

        // Damped nose orientation (locks steady during wrap so lips cradle dot dead-center)
        const lookDx = lookX - this.x;
        const lookDy = lookY - this.y;
        const lookDist = Math.hypot(lookDx, lookDy);
        let desiredAngle = this.angle;
        if (Math.hypot(obsForce.fx, obsForce.fy) > 0.08 && curSpeed > 0.25) {
          desiredAngle = Math.atan2(this.velocityY, this.velocityX);
        } else if (lookDist > 10) {
          desiredAngle = Math.atan2(lookDy, lookDx);
        } else if (curSpeed > 0.15) {
          desiredAngle = Math.atan2(this.velocityY, this.velocityX);
        }

        const angleErr = normalizeAngle(desiredAngle - this.angle);
        const angGain = wrapping ? 0.001 : activelyEngulfing ? 0.0025 : (finalAlignSlowdown ? 0.028 : 0.017);
        this.angularVelocity += angleErr * angGain * dt;
        this.angularVelocity *= Math.pow(wrapping ? 0.68 : 0.76, dt);
        const maxAngVel = wrapping ? 0.004 : activelyEngulfing ? 0.010 : 0.065;
        this.angularVelocity = clamp(this.angularVelocity, -maxAngVel, maxAngVel);
        this.angle = normalizeAngle(this.angle + this.angularVelocity * dt);

        this.deflectSideFood(foodParticles, dt);

        // 3-phase phagocytosis synced directly to lip/cup aperture:
        //   0.00–0.34 Reach & Cradle (scale 1.0, food glides into wide concave pocket)
        //   0.34–0.58 Pinch & Tuck   (lips curl shut behind food; vacuole forms inside)
        //   0.58–1.00 Internal Swallow (vacuole glides straight down midline -> phagosome, scale 1.0->0.84)
        for (let i = this.bites.length - 1; i >= 0; i--) {
          const bite = this.bites[i];
          bite.progress = Math.min(1, bite.progress + dt / bite.duration);
          const p = bite.progress;

          const cradleX = this.rx - bite.cupDepth * 0.04;
          const tuckX = this.rx - bite.cupDepth * 1.15 - bite.outerR;
          const endX = this.phagosome.x + bite.destX;
          const endY = this.phagosome.y + bite.destY;

          if (p < 0.34) {
            const k = easeInOutSine(p / 0.34);
            bite.food.localX = bite.localStartX + (cradleX - bite.localStartX) * k;
            bite.food.localY = bite.localStartY * (1 - k);
            bite.food.engulfScale = 1.0;
          } else if (p < 0.58) {
            const k = easeInOutSine((p - 0.34) / 0.24);
            bite.food.localX = cradleX + (tuckX - cradleX) * k;
            bite.food.localY = 0;
            bite.food.engulfScale = 1.0;
          } else {
            const k = easeInOutSine((p - 0.58) / 0.42);
            bite.food.localX = tuckX + (endX - tuckX) * k;
            bite.food.localY = endY * k;
            // Exact 0.84 arrival scale matches phagosome particle size (zero pop on handoff)
            bite.food.engulfScale = 1 - 0.16 * easeOutCubic(k);
          }

          if (p >= 1) {
            bite.food.eaten = true;
            bite.food.engulfing = false;
            this.phagosome.particles.push({
              size: bite.food.size * 0.84,
              rgb: bite.food.rgb,
              hollow: bite.food.hollow,
              x: bite.destX,
              y: bite.destY,
              alpha: 1,
              fadingOut: false,
              age: 0,
            });
            let activeCount = 0;
            let firstActive = null;
            for (let k = 0; k < this.phagosome.particles.length; k++) {
              const item = this.phagosome.particles[k];
              if (!item.fadingOut) {
                if (!firstActive) firstActive = item;
                activeCount++;
              }
            }
            if (activeCount > 13 && firstActive) firstActive.fadingOut = true;
            this.phagosome.pulseVel += 0.028;
            this.bites.splice(i, 1);
          }
        }

        const springForce = -this.phagosome.pulse * 0.14;
        this.phagosome.pulseVel = (this.phagosome.pulseVel + springForce * dt) * Math.pow(0.84, dt);
        this.phagosome.pulse += this.phagosome.pulseVel * dt;

        for (let i = this.phagosome.particles.length - 1; i >= 0; i--) {
          const p = this.phagosome.particles[i];
          p.age += dt * 0.02;
          if (p.fadingOut) {
            p.alpha -= 0.022 * dt;
            if (p.alpha <= 0) this.phagosome.particles.splice(i, 1);
          }
        }

        const swimBoost = 1 + curSpeed * 0.35;
        for (let i = 0; i < this.flagella.length; i++) {
          this.flagella[i].phase += this.flagella[i].speed * swimBoost * dt;
        }
        for (let i = 0; i < this.cytoplasmicDots.length; i++) {
          const dot = this.cytoplasmicDots[i];
          dot.x = dot.baseX + Math.sin(this.time * dot.speed + dot.phaseX) * dot.drift;
          dot.y = dot.baseY + Math.cos(this.time * dot.speed * 0.85 + dot.phaseY) * dot.drift;
        }
      }

      membraneRadiusOffset(angle) {
        const t = this.time;
        let dr = (
          Math.sin(angle * 3 + t * 2.0) * 1.4 +
          Math.sin(angle * 5 - t * 2.5 + 1.1) * 0.8 +
          Math.sin(angle * 2 + t * 1.15) * 0.9
        ) * HS;

        for (let i = 0; i < this.bites.length; i++) {
          const bite = this.bites[i];
          const p = bite.progress;
          const diff = normalizeAngle(angle);

          // Wide rounded lips open quickly (0..0.24), hold wide around the food (0.24..0.34),
          // then curl gently shut inward (0.34..0.60)
          let armEnv = 0;
          let lipAngle = bite.mouthSpan;
          if (p < 0.24) {
            armEnv = easeOutCubic(p / 0.24);
          } else if (p < 0.34) {
            armEnv = 1.0;
          } else if (p < 0.60) {
            const closeFrac = easeInOutSine((p - 0.34) / 0.26);
            armEnv = 1 - closeFrac;
            lipAngle = bite.mouthSpan * (1 - 0.62 * closeFrac);
          }

          if (armEnv > 0.001) {
            const armSigma = Math.max(0.20, bite.mouthSpan * 0.30);
            const leftArm = Math.exp(-Math.pow((diff - lipAngle) / armSigma, 2));
            const rightArm = Math.exp(-Math.pow((diff + lipAngle) / armSigma, 2));
            dr += (leftArm + rightArm) * armEnv * bite.armReach;
          }

          // Deep smooth concave cup matches food clearance, relaxing cleanly after tuck
          let cupEnv = 0;
          if (p < 0.18) {
            cupEnv = easeOutCubic(p / 0.18);
          } else if (p < 0.40) {
            cupEnv = 1.0;
          } else if (p < 0.72) {
            cupEnv = 1 - easeInOutSine((p - 0.40) / 0.32);
          }

          if (cupEnv > 0.001) {
            const cupSigma = Math.max(0.32, bite.mouthSpan * 0.72);
            const cupShape = Math.exp(-Math.pow(diff / cupSigma, 2));
            dr -= cupShape * cupEnv * bite.cupDepth;
          }
        }

        return dr;
      }

      draw() {
        ctx.save();
        ctx.translate(this.x, this.y);
        ctx.rotate(this.angle);

        // Subtle ambient contact shadow underneath the frosted body
        ctx.beginPath();
        ctx.ellipse(1.5 * HS, 4.5 * HS, this.rx * 0.94, this.ry * 0.88, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(65, 65, 65, 0.045)';
        ctx.fill();

        // Rear flagella (pre-allocated point arrays)
        ctx.strokeStyle = 'rgba(75, 75, 75, 0.34)';
        ctx.lineWidth = Math.max(1.0, 1.3 * HS);
        ctx.lineCap = 'round';
        for (let fIdx = 0; fIdx < this.flagella.length; fIdx++) {
          const f = this.flagella[fIdx];
          const dr = this.membraneRadiusOffset(f.angle);
          const cosF = Math.cos(f.angle);
          const sinF = Math.sin(f.angle);
          const anchorX = cosF * (this.rx + dr - 1.5 * HS);
          const anchorY = sinF * (this.ry + dr - 1.5 * HS);
          const cosP = -sinF;
          const sinP = cosF;
          const pts = f.pts;
          const segments = pts.length - 1;
          for (let i = 0; i <= segments; i++) {
            const frac = i / segments;
            const dist = frac * f.length;
            const wave = Math.sin(frac * Math.PI * 2.4 - f.phase) * f.amp * Math.pow(frac, 1.5);
            pts[i].x = anchorX + cosF * dist + cosP * wave;
            pts[i].y = anchorY + sinF * dist + sinP * wave;
          }
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < segments; i++) {
            ctx.quadraticCurveTo(pts[i].x, pts[i].y, (pts[i].x + pts[i + 1].x) * 0.5, (pts[i].y + pts[i + 1].y) * 0.5);
          }
          ctx.lineTo(pts[segments].x, pts[segments].y);
          ctx.stroke();
        }

        // High-res membrane contour (pre-allocated buffer)
        for (let i = 0; i < this.membraneCount; i++) {
          const angle = (i / this.membraneCount) * Math.PI * 2;
          const dr = this.membraneRadiusOffset(angle);
          this.membranePoints[i].x = Math.cos(angle) * (this.rx + dr);
          this.membranePoints[i].y = Math.sin(angle) * (this.ry + dr);
        }

        // 1. Body fill
        traceSmoothClosedPath(this.membranePoints);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
        ctx.fill();
        ctx.fillStyle = 'rgba(105, 105, 105, 0.10)';
        ctx.fill();

        // 2. Clipped internal organelles (never bleed across the membrane stroke)
        ctx.save();
        traceSmoothClosedPath(this.membranePoints);
        ctx.clip();

        // Whisper-soft inner nucleus ellipse
        ctx.beginPath();
        ctx.ellipse(8 * HS, -3 * HS, 10.5 * HS, 7.5 * HS, 0.18, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(105, 105, 105, 0.08)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(105, 105, 105, 0.22)';
        ctx.lineWidth = Math.max(0.8, 1.0 * HS);
        ctx.stroke();

        // Phagosome vesicle (pre-allocated buffer)
        const phago = this.phagosome;
        const pRadius = phago.radius * (1 + phago.pulse);
        for (let i = 0; i < this.phagoCount; i++) {
          const a = (i / this.phagoCount) * Math.PI * 2;
          const wobble = (Math.sin(a * 3 - this.time * 1.4) * 0.85 + Math.cos(a * 5 + this.time * 1.1) * 0.45) * HS;
          const r = pRadius + wobble;
          this.phagoPoints[i].x = phago.x + Math.cos(a) * r;
          this.phagoPoints[i].y = phago.y + Math.sin(a) * r;
        }
        traceSmoothClosedPath(this.phagoPoints);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(130, 130, 130, 0.50)';
        ctx.lineWidth = Math.max(1.0, 1.35 * HS);
        ctx.stroke();

        for (let i = 0; i < phago.particles.length; i++) {
          const p = phago.particles[i];
          const bobX = Math.sin(this.time * 0.8 + p.age * 1.7 + p.x) * 0.75 * HS;
          const bobY = Math.cos(this.time * 0.7 + p.age * 1.3 + p.y) * 0.75 * HS;
          drawFoodDot(phago.x + p.x + bobX, phago.y + p.y + bobY, p.size, p.rgb, p.hollow, p.alpha);
        }

        ctx.fillStyle = 'rgba(75, 75, 75, 0.30)';
        for (let i = 0; i < this.cytoplasmicDots.length; i++) {
          const dot = this.cytoplasmicDots[i];
          ctx.beginPath();
          ctx.arc(dot.x, dot.y, dot.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // 3. Engulfed food + budding vacuole (between fill & stroke: visible in open pocket, tucked cleanly behind closing lips)
        for (let i = 0; i < this.bites.length; i++) {
          const bite = this.bites[i];
          const food = bite.food;
          const p = bite.progress;
          const scale = food.engulfScale || 1;
          if (p >= 0.36) {
            const vacIn = clamp((p - 0.36) / 0.18, 0, 1);
            const vacOut = p > 0.84 ? 1 - (p - 0.84) / 0.16 : 1;
            const vacAlpha = vacIn * vacOut * 0.58;
            if (vacAlpha > 0.01) {
              ctx.beginPath();
              ctx.arc(food.localX, food.localY, food.size * scale + 2.4 * HS, 0, Math.PI * 2);
              ctx.fillStyle = `rgba(255, 255, 255, ${vacAlpha * 0.9})`;
              ctx.fill();
              ctx.strokeStyle = `rgba(120, 120, 120, ${vacAlpha * 0.65})`;
              ctx.lineWidth = Math.max(0.8, 0.95 * HS);
              ctx.stroke();
            }
          }
          drawFoodDot(
            food.localX,
            food.localY,
            food.size * scale,
            food.rgb,
            food.hollow,
            food.fadeOpacity
          );
        }

        // 4. Crisp membrane outline stroke drawn ON TOP so closing lips tuck the dot cleanly under the rim
        traceSmoothClosedPath(this.membranePoints);
        ctx.strokeStyle = 'rgba(65, 65, 65, 0.42)';
        ctx.lineWidth = Math.max(1.3, 1.9 * HS);
        ctx.lineJoin = 'round';
        ctx.stroke();

        ctx.restore();
      }
    }

    // Dainty wandering mono-flagellate (never eats or steals food from the hero)
    class GrazingFlagellate {
      constructor(x, y, tint, idx) {
        this.idx = idx;
        this.x = x;
        this.y = y;
        this.angle = Math.random() * Math.PI * 2;
        this.vx = Math.cos(this.angle) * 0.45;
        this.vy = Math.sin(this.angle) * 0.45;
        this.phase = Math.random() * Math.PI * 2;
        this.radius = 10.2 * CS;
        this.maxSpeed = 1.36;
        this.tint = tint;
        this.opacity = 0.15;
        this.wanderX = x;
        this.wanderY = y;
        this.wanderTimer = Math.random() * 90;
        this.bodyPts = Array.from({ length: 20 }, () => ({ x: 0, y: 0 }));
      }

      update(hero, flagellates, obstacles, now, deltaTime) {
        const speedScale = reducedMotion ? 0.28 : 1.0;
        const dt = deltaTime * speedScale;
        this.phase += dt * 0.14;
        if (this.opacity < 1) this.opacity = Math.min(1, this.opacity + 0.02 * deltaTime);

        let ax = 0;
        let ay = 0;

        // Soft separation from sibling flagellates
        for (let i = 0; i < flagellates.length; i++) {
          const other = flagellates[i];
          if (other === this) continue;
          const dx = this.x - other.x;
          const dy = this.y - other.y;
          const d = Math.hypot(dx, dy);
          const minSep = this.radius + other.radius + 42 * CS;
          if (d > 0.001 && d < minSep) {
            const k = (minSep - d) / minSep;
            ax += (dx / d) * k * 0.12;
            ay += (dy / d) * k * 0.12;
          }
        }

        // Gently yield when the hero phagocyte cruises close
        const hx = this.x - hero.x;
        const hy = this.y - hero.y;
        const hDist = Math.hypot(hx, hy);
        const scatterRadius = hero.bodyRadius + this.radius + 62 * CS;
        if (hDist > 0.001 && hDist < scatterRadius) {
          const sFrac = 1 - hDist / scatterRadius;
          ax += (hx / hDist) * sFrac * sFrac * 0.14;
          ay += (hy / hDist) * sFrac * sFrac * 0.14;
        }

        // Calm wandering with subtle pull toward click clusters or cursor plume
        const clusterInfo = !reducedMotion ? getStrongestCluster(this.x, this.y, 440) : null;
        const mouseRecent = !reducedMotion &&
          mouseActive &&
          mouseX !== null &&
          mouseY !== null &&
          (now - mouseLastMoved) < 2200;

        let targetX = this.wanderX;
        let targetY = this.wanderY;
        let seekGain = 0.015;

        if (clusterInfo && clusterInfo.dist > 44) {
          targetX = clusterInfo.cluster.x;
          targetY = clusterInfo.cluster.y;
          seekGain = 0.025;
        } else if (mouseRecent) {
          const mx = mouseX - this.x;
          const my = mouseY - this.y;
          const md = Math.hypot(mx, my);
          const orbit = 42 + this.idx * 18;
          if (md < 340 && md > orbit) {
            targetX = mouseX;
            targetY = mouseY;
            seekGain = 0.022;
          } else if (md <= orbit && md > 0.001) {
            ax += (-my / md) * 0.020;
            ay += (mx / md) * 0.020;
            seekGain = 0;
          } else {
            this.wanderTimer -= dt;
          }
        } else {
          this.wanderTimer -= dt;
        }

        if (this.wanderTimer <= 0 || Math.hypot(this.wanderX - this.x, this.wanderY - this.y) < 38) {
          const pt = pickOpenPoint(obstacles, 28 * CS, 60);
          this.wanderX = pt.x;
          this.wanderY = pt.y;
          this.wanderTimer = 175 + Math.random() * 190;
        }

        if (seekGain > 0) {
          const tx = targetX - this.x;
          const ty = targetY - this.y;
          const td = Math.hypot(tx, ty);
          if (td > 2) {
            ax += (tx / td) * seekGain;
            ay += (ty / td) * seekGain;
          }
        }

        ax += Math.cos(this.phase * 0.36 + this.idx * 2.1) * 0.009;
        ay += Math.sin(this.phase * 0.30 + this.idx * 1.7) * 0.009;

        const obsForce = computeObstacleAvoidance(
          this.x,
          this.y,
          this.vx,
          this.vy,
          this.radius,
          24 * CS,
          obstacles
        );
        ax += obsForce.fx;
        ay += obsForce.fy;
        this.x += obsForce.pushX * dt;
        this.y += obsForce.pushY * dt;

        const pad = 42 * CS;
        if (this.x < pad) ax += (pad - this.x) * 0.008;
        if (this.x > width - pad) ax -= (this.x - (width - pad)) * 0.008;
        if (this.y < pad) ay += (pad - this.y) * 0.008;
        if (this.y > height - pad) ay -= (this.y - (height - pad)) * 0.008;

        this.vx += ax * dt;
        this.vy += ay * dt;
        const damping = Math.pow(0.958, dt);
        this.vx *= damping;
        this.vy *= damping;

        const speed = Math.hypot(this.vx, this.vy);
        if (speed > this.maxSpeed) {
          this.vx = (this.vx / speed) * this.maxSpeed;
          this.vy = (this.vy / speed) * this.maxSpeed;
        } else if (speed < 0.14 && !reducedMotion) {
          this.vx += Math.cos(this.angle) * 0.015 * dt;
          this.vy += Math.sin(this.angle) * 0.015 * dt;
        }

        this.x += this.vx * dt;
        this.y += this.vy * dt;

        if (speed > 0.06) {
          const targetAng = Math.atan2(this.vy, this.vx);
          this.angle = normalizeAngle(this.angle + normalizeAngle(targetAng - this.angle) * 0.085 * dt);
        }
      }

      draw() {
        if (this.opacity <= 0.01) return;
        const rx = 9.5 * CS;
        const ry = 6.1 * CS;
        const tint = this.tint;

        ctx.save();
        ctx.translate(this.x, this.y);
        ctx.rotate(this.angle + Math.sin(this.phase * 1.6) * 0.06);
        ctx.globalAlpha = this.opacity;

        // Trailing whip flagellum
        const flagLen = 19 * CS;
        const anchorX = -rx * 0.9;
        ctx.beginPath();
        ctx.moveTo(anchorX, 0);
        let prevX = anchorX;
        let prevY = 0;
        for (let i = 1; i <= 8; i++) {
          const f = i / 8;
          const px = anchorX - f * flagLen;
          const py = Math.sin(f * Math.PI * 2.2 - this.phase * 1.9) * 3.5 * CS * Math.pow(f, 1.3);
          ctx.quadraticCurveTo(prevX, prevY, (prevX + px) * 0.5, (prevY + py) * 0.5);
          prevX = px;
          prevY = py;
        }
        ctx.lineTo(prevX, prevY);
        ctx.strokeStyle = 'rgba(75, 75, 75, 0.34)';
        ctx.lineWidth = Math.max(0.85, 1.05 * CS);
        ctx.lineCap = 'round';
        ctx.stroke();

        // Smooth pear body (pre-allocated buffer)
        const n = this.bodyPts.length;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          const taper = 1 + 0.14 * Math.cos(a);
          const wobble = Math.sin(a * 2 + this.phase * 0.55) * 0.42 * CS;
          this.bodyPts[i].x = Math.cos(a) * (rx + wobble);
          this.bodyPts[i].y = Math.sin(a) * (ry * taper + wobble * 0.6);
        }
        traceSmoothClosedPath(this.bodyPts);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.66)';
        ctx.fill();
        ctx.fillStyle = `rgba(${tint.r},${tint.g},${tint.b},0.14)`;
        ctx.fill();
        ctx.strokeStyle = 'rgba(68, 68, 68, 0.44)';
        ctx.lineWidth = Math.max(0.9, 1.18 * CS);
        ctx.stroke();

        // Tiny internal organelle specks
        ctx.beginPath();
        ctx.arc(-2.0 * CS, 0.4 * CS, 1.9 * CS, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${tint.r},${tint.g},${tint.b},0.46)`;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(2.6 * CS, -0.5 * CS, 1.4 * CS, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(75, 75, 75, 0.28)';
        ctx.fill();

        ctx.restore();
      }
    }

    // Passive top-right corner-anchored curved chain of bigger, varied dividing bacilli
    // (concave side cradles the top-right corner (w, 0) cleanly on desktop and mobile)
    const ARCH_TINTS = [
      { r: 112, g: 122, b: 130 }, // slate-grey
      { r: 114, g: 134, b: 124 }, // muted sage-grey
      { r: 104, g: 136, b: 158 }, // dusty-blue
      { r: 142, g: 134, b: 122 }, // warm-stone
      { r: 102, g: 138, b: 138 }, // whisper-teal
    ];

    class BacilliArch {
      constructor() {
        this.BS = 1.0;
        this.flexPhase = Math.random() * Math.PI * 2;
        this.divideTimer = 170; // ~2.8s pause before first calm elongation
        this.dividingCell = null;
        this.divideProgress = 0;
        this.scrollShift = 0;
        this.sampleCount = 64;
        this.samples = Array.from({ length: this.sampleCount + 1 }, () => ({
          x: 0,
          y: 0,
          tx: 1,
          ty: 0,
          s: 0,
        }));
        this.arcLen = 0;
        this.lastW = 0;
        this.lastH = 0;
        this.p0x = 0; this.p0y = 0;
        this.p1x = 0; this.p1y = 0;
        this.p2x = 0; this.p2y = 0;
        this.cells = [];
        this.cellLayout = Array.from({ length: 40 }, () => ({
          x: 0,
          y: 0,
          angle: 0,
          s: 0,
          len: 0,
          valid: false,
        }));

        // Randomized card-safe anchor ratios (fixed per page load, stable across resize)
        this.dP0xFrac = 0.66 + Math.random() * 0.22; // [0.66, 0.88]
        this.dP2yFrac = 0.34 + Math.random() * 0.26; // [0.34, 0.60]
        const dMidX = (this.dP0xFrac + 1.02) * 0.5;
        const dMidY = (-0.02 + this.dP2yFrac) * 0.5;
        this.dP1xFrac = clamp(dMidX - (0.06 + Math.random() * 0.08), 0.60, 0.90);
        this.dP1yFrac = clamp(dMidY + (0.06 + Math.random() * 0.08), 0.18, 0.50);

        this.mP0xFrac = 0.48 + Math.random() * 0.30; // [0.48, 0.78]
        this.mP2yFrac = 0.24 + Math.random() * 0.18; // [0.24, 0.42]
        const mMidX = (this.mP0xFrac + 1.04) * 0.5;
        const mMidY = (-0.02 + this.mP2yFrac) * 0.5;
        this.mP1xFrac = clamp(mMidX - (0.08 + Math.random() * 0.10), 0.44, 0.82);
        this.mP1yFrac = clamp(mMidY + (0.06 + Math.random() * 0.08), 0.14, 0.36);

        this.waveAmp1 = 8.0 + Math.random() * 10.0;
        this.waveAmp2 = 3.5 + Math.random() * 5.0;
        this.wavePhase1 = Math.random() * Math.PI * 2;
        this.wavePhase2 = Math.random() * Math.PI * 2;

        this.updateCurve(true);
        this.populateInitialChain();
      }

      createCell(parent = null, lenFactor = 1.0, sepFactor = 1.0) {
        const bs = this.BS;
        const tint = parent
          ? parent.tint
          : ARCH_TINTS[Math.floor(Math.random() * ARCH_TINTS.length)];
        const rad = parent
          ? clamp(parent.rad * (0.94 + Math.random() * 0.12), 5.0 * bs, 6.4 * bs)
          : (5.0 + Math.random() * 1.4) * bs; // width 10.0–12.8px desktop
        const widthPx = rad * 2;
        const minMatureLen = Math.max(28 * bs, widthPx * 2.4);
        const maxMatureLen = Math.min(44 * bs, widthPx * 3.6);
        let baseLen = parent
          ? clamp(parent.baseLen * (0.92 + Math.random() * 0.16), minMatureLen, maxMatureLen)
          : minMatureLen + Math.random() * Math.max(1, maxMatureLen - minMatureLen);
        // Guarantee freshly divided daughters always stay >= 2.0:1 (zero square stubs)
        if (baseLen * lenFactor < widthPx * 2.0) {
          baseLen = clamp((widthPx * 2.0) / Math.max(lenFactor, 0.5), minMatureLen, maxMatureLen);
        }
        const numGranules = 1 + Math.floor(Math.random() * 2);
        const granules = [];
        for (let i = 0; i < numGranules; i++) {
          granules.push({
            fx: (Math.random() - 0.5) * 1.1,
            fy: (Math.random() - 0.5) * 0.72,
            r: (0.72 + Math.random() * 0.55) * bs,
          });
        }
        // ~26% of mature non-dividing cells carry a phase-bright refractile endospore
        const hasSpore = !parent && Math.random() < 0.26;
        const sporeRoll = Math.random();
        return {
          baseLen,
          rad,
          gapAfter: 0, // Touching pole-to-pole junctions (zero centerline air gaps)
          lenFactor,
          sepFactor,
          bend: (Math.random() - 0.5) * 0.14,
          yawJitter: (Math.random() - 0.5) * 0.04,
          latJitter: 0, // Flush aligned contacts
          tint,
          nucleoidCount: hasSpore ? 0 : Math.floor(Math.random() * 3),
          granules,
          hasHalo: Math.random() < 0.28,
          hasEndShade: Math.random() < 0.35,
          hasSpore,
          sporeOffset: sporeRoll < 0.33 ? -0.38 : (sporeRoll < 0.66 ? 0.38 : 0),
          sporeLenFrac: 0.13 + Math.random() * 0.05, // diameter 26–36% of elongated rod length
          sporeWidFrac: 0.56 + Math.random() * 0.12, // 56–68% of rod width
        };
      }

      updateCurve(force = false) {
        const w = width;
        const h = height;
        const isNarrow = w < 768;
        const newBS = clamp(config.baseScale / 0.64, 0.66, 1.25);
        if (!force && w === this.lastW && h === this.lastH && reducedMotion) return;
        this.BS = newBS;
        this.lastW = w;
        this.lastH = h;

        const swayX = Math.sin(this.flexPhase) * 6.0 * this.BS;
        const swayY = Math.cos(this.flexPhase * 0.82) * 5.0 * this.BS;

        if (isNarrow) {
          this.p0x = this.mP0xFrac * w;
          this.p0y = -0.02 * h;
          this.p1x = this.mP1xFrac * w + swayX;
          this.p1y = this.mP1yFrac * h + swayY;
          this.p2x = 1.04 * w;
          this.p2y = this.mP2yFrac * h;
        } else {
          this.p0x = this.dP0xFrac * w;
          this.p0y = -0.02 * h;
          this.p1x = clamp(this.dP1xFrac * w + swayX, 0.60 * w, 0.92 * w);
          this.p1y = this.dP1yFrac * h + swayY;
          this.p2x = 1.02 * w;
          this.p2y = this.dP2yFrac * h;
        }

        // First pass: base quadratic curve + randomized organic low-frequency normal undulation
        const N = this.sampleCount;
        const wavePhase = Math.sin(this.flexPhase * 0.55) * 0.35;
        for (let i = 0; i <= N; i++) {
          const t = i / N;
          const u = 1 - t;
          const bx = u * u * this.p0x + 2 * u * t * this.p1x + t * t * this.p2x;
          const by = u * u * this.p0y + 2 * u * t * this.p1y + t * t * this.p2y;
          const dxdt = 2 * u * (this.p1x - this.p0x) + 2 * t * (this.p2x - this.p1x);
          const dydt = 2 * u * (this.p1y - this.p0y) + 2 * t * (this.p2y - this.p1y);
          const dLen = Math.max(Math.hypot(dxdt, dydt), 0.0001);
          const nx = -dydt / dLen;
          const ny = dxdt / dLen;
          const env = Math.sin(t * Math.PI);
          const undulate = (
            Math.sin(t * Math.PI * 2.3 + this.wavePhase1 + wavePhase) * this.waveAmp1 +
            Math.sin(t * Math.PI * 4.1 + this.wavePhase2) * this.waveAmp2
          ) * this.BS * env;
          const slot = this.samples[i];
          slot.x = bx + nx * undulate;
          slot.y = by + ny * undulate;
        }

        // Second pass: true tangents & cumulative arc length along the undulating filament
        let accum = 0;
        for (let i = 0; i <= N; i++) {
          const cur = this.samples[i];
          if (i > 0) {
            const prev = this.samples[i - 1];
            accum += Math.hypot(cur.x - prev.x, cur.y - prev.y);
          }
          cur.s = accum;
          const a = this.samples[i > 0 ? i - 1 : 0];
          const b = this.samples[i < N ? i + 1 : N];
          const tx = b.x - a.x;
          const ty = b.y - a.y;
          const tLen = Math.max(Math.hypot(tx, ty), 0.0001);
          cur.tx = tx / tLen;
          cur.ty = ty / tLen;
        }
        this.arcLen = accum;
      }

      sampleAtS(s) {
        const samples = this.samples;
        const N = this.sampleCount;
        if (s <= 0) {
          const a = samples[0];
          return { x: a.x + a.tx * s, y: a.y + a.ty * s, tx: a.tx, ty: a.ty };
        }
        if (s >= this.arcLen) {
          const a = samples[N];
          const extra = s - this.arcLen;
          return { x: a.x + a.tx * extra, y: a.y + a.ty * extra, tx: a.tx, ty: a.ty };
        }
        let lo = 0;
        let hi = N;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (samples[mid].s <= s) lo = mid;
          else hi = mid;
        }
        const a = samples[lo];
        const b = samples[hi];
        const span = Math.max(b.s - a.s, 0.0001);
        const f = (s - a.s) / span;
        const tx = a.tx + (b.tx - a.tx) * f;
        const ty = a.ty + (b.ty - a.ty) * f;
        const tLen = Math.max(Math.hypot(tx, ty), 0.0001);
        return {
          x: a.x + (b.x - a.x) * f,
          y: a.y + (b.y - a.y) * f,
          tx: tx / tLen,
          ty: ty / tLen,
        };
      }

      totalSpan() {
        let sum = 0;
        const cells = this.cells;
        for (let i = 0; i < cells.length; i++) {
          sum += cells[i].baseLen * cells[i].lenFactor;
          if (i < cells.length - 1) sum += cells[i].gapAfter * Math.min(cells[i].sepFactor, cells[i + 1].sepFactor);
        }
        return sum;
      }

      populateInitialChain() {
        this.cells.length = 0;
        this.scrollShift = -42 * this.BS;
        const target = this.arcLen + 96 * this.BS;
        while (this.totalSpan() < target && this.cells.length < 36) {
          this.cells.push(this.createCell(null, 1.0, 1.0));
        }
      }

      computeLayout() {
        const n = this.cells.length;
        let s = this.scrollShift;
        for (let i = 0; i < n; i++) {
          const c = this.cells[i];
          const len = c.baseLen * c.lenFactor;
          const sCenter = s + len * 0.5;
          const pt = this.sampleAtS(sCenter);
          const nx = -pt.ty;
          const ny = pt.tx;
          const slot = this.cellLayout[i];
          slot.x = pt.x + nx * c.latJitter;
          slot.y = pt.y + ny * c.latJitter;
          slot.angle = Math.atan2(pt.ty, pt.tx) + c.yawJitter;
          slot.s = sCenter;
          slot.len = len;
          slot.valid = i < this.cellLayout.length;
          if (i < n - 1) s += len + c.gapAfter * Math.min(c.sepFactor, this.cells[i + 1].sepFactor);
        }
      }

      update(deltaTime) {
        const speedScale = reducedMotion ? 0.2 : 1.0;
        const dt = deltaTime * speedScale;
        this.flexPhase += dt * 0.0046; // Calm ~22s breathing wave
        this.updateCurve(false);

        // Gently grow recently divided sisters & ease their gap open
        for (let i = 0; i < this.cells.length; i++) {
          const c = this.cells[i];
          if (c !== this.dividingCell && c.lenFactor < 1.0) {
            c.lenFactor = Math.min(1.0, c.lenFactor + 0.00072 * dt);
          }
          if (c.sepFactor < 1.0) {
            c.sepFactor = Math.min(1.0, c.sepFactor + 0.012 * dt);
          }
        }

        // Slow visible interior division pushing neighbors symmetrically toward viewport edges
        if (!reducedMotion) {
          if (this.dividingCell) {
            const idx = this.cells.indexOf(this.dividingCell);
            if (idx === -1) {
              this.dividingCell = null;
              this.divideProgress = 0;
            } else {
              const prevLen = this.dividingCell.baseLen * this.dividingCell.lenFactor;
              this.divideProgress = Math.min(1, this.divideProgress + dt / 460); // ~7.7s smooth split
              this.dividingCell.lenFactor = 1.0 + 0.88 * easeInOutSine(Math.min(1, this.divideProgress / 0.64));
              const newLen = this.dividingCell.baseLen * this.dividingCell.lenFactor;
              // Shift start backward by half of growth so cell divides symmetrically in place
              this.scrollShift -= (newLen - prevLen) * 0.5;

              if (this.divideProgress >= 1) {
                const parent = this.dividingCell;
                const oldSpan = parent.baseLen * parent.lenFactor;
                const a = this.createCell(parent, 0.90 + Math.random() * 0.06, 1.0);
                const b = this.createCell(parent, 0.90 + Math.random() * 0.06, 1.0);
                const newSpan = a.baseLen * a.lenFactor + b.baseLen * b.lenFactor;
                this.scrollShift -= (newSpan - oldSpan) * 0.5;
                this.cells.splice(idx, 1, a, b);
                this.dividingCell = null;
                this.divideProgress = 0;
                this.divideTimer = 220 + Math.random() * 140;
              }
            }
          } else {
            this.divideTimer -= dt;
            if (this.divideTimer <= 0 && this.cells.length > 0) {
              this.computeLayout();
              const candidates = [];
              for (let i = 0; i < this.cells.length; i++) {
                const slot = this.cellLayout[i];
                const c = this.cells[i];
                // Never divide sporulating cells (endospores live strictly inside non-dividing cells)
                if (!c.hasSpore && c.lenFactor >= 0.96 && slot.s > this.arcLen * 0.16 && slot.s < this.arcLen * 0.82) {
                  candidates.push(c);
                }
              }
              if (candidates.length > 0) {
                this.dividingCell = candidates[Math.floor(Math.random() * candidates.length)];
                this.divideProgress = 0;
              } else {
                this.divideTimer = 70;
              }
            }
          }
        }

        // Silently retire cells fully past offscreen ends (zero pop) and refill if resized larger
        const marginOff = 68 * this.BS;
        while (this.cells.length > 4) {
          const first = this.cells[0];
          const firstSpan = first.baseLen * first.lenFactor + first.gapAfter * first.sepFactor;
          if (this.scrollShift + firstSpan < -marginOff) {
            if (first === this.dividingCell) this.dividingCell = null;
            this.cells.shift();
            this.scrollShift += firstSpan;
          } else {
            break;
          }
        }
        while (this.cells.length > 4) {
          const total = this.totalSpan();
          const last = this.cells[this.cells.length - 1];
          const lastLen = last.baseLen * last.lenFactor;
          if (this.scrollShift + total - lastLen > this.arcLen + marginOff) {
            if (last === this.dividingCell) this.dividingCell = null;
            this.cells.pop();
          } else {
            break;
          }
        }
        while (this.scrollShift > -28 * this.BS && this.cells.length < 36) {
          const fresh = this.createCell(null, 1.0, 1.0);
          const span = fresh.baseLen + fresh.gapAfter;
          this.cells.unshift(fresh);
          this.scrollShift -= span;
        }
        while (this.scrollShift + this.totalSpan() < this.arcLen + 28 * this.BS && this.cells.length < 36) {
          this.cells.push(this.createCell(null, 1.0, 1.0));
        }
      }

      drawBacillusBody(c, halfLen, pinch, isFirst, isLast) {
        const showSpore = c.hasSpore && pinch <= 0.01 && c !== this.dividingCell && c.lenFactor >= 0.94;
        const rad = c.rad + (showSpore ? 0.55 * this.BS : 0);
        // Smooth rounded dome/pill caps kissing tangentially at poles (no boxy corners)
        const rL = Math.min(rad * (isFirst ? 0.92 : 0.86), halfLen * 0.48);
        const rR = Math.min(rad * (isLast ? 0.92 : 0.86), halfLen * 0.48);
        const bendPx = c.bend * halfLen * 0.55;
        const waist = rad * 0.68 * pinch;
        const tint = c.tint;

        // Elongated rounded-capsule contour with gentle organic bend & kissing poles
        const traceBody = (inflate = 0) => {
          const hL = halfLen + inflate;
          const r = rad + inflate;
          const rl = rL + inflate * 0.55;
          const rr = rR + inflate * 0.55;
          const topMid = -bendPx * 0.5 - r + waist;
          const botMid = -bendPx * 0.5 + r - waist;
          const capY = bendPx * 0.25;
          ctx.beginPath();
          ctx.moveTo(-hL + rl, capY - r);
          ctx.quadraticCurveTo(0, topMid, hL - rr, capY - r);
          ctx.quadraticCurveTo(hL, capY - r, hL, capY - r + rr);
          ctx.lineTo(hL, capY + r - rr);
          ctx.quadraticCurveTo(hL, capY + r, hL - rr, capY + r);
          ctx.quadraticCurveTo(0, botMid, -hL + rl, capY + r);
          ctx.quadraticCurveTo(-hL, capY + r, -hL, capY + r - rl);
          ctx.lineTo(-hL, capY - r + rl);
          ctx.quadraticCurveTo(-hL, capY - r, -hL + rl, capY - r);
          ctx.closePath();
        };

        if (c.hasHalo) {
          traceBody(1.9 * this.BS);
          ctx.fillStyle = `rgba(${tint.r},${tint.g},${tint.b},0.045)`;
          ctx.fill();
        }

        traceBody(0);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.fill();
        ctx.fillStyle = `rgba(${tint.r},${tint.g},${tint.b},0.12)`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${tint.r - 36},${tint.g - 36},${tint.b - 36},0.44)`;
        ctx.lineWidth = Math.max(0.9, 1.05 * this.BS);
        ctx.stroke();

        // Whisper-soft kissing pole contact (rounded domes touch tangentially without a flat hard bar)
        if (!isLast) {
          ctx.beginPath();
          ctx.moveTo(halfLen, bendPx * 0.25 - rad * 0.16);
          ctx.lineTo(halfLen, bendPx * 0.25 + rad * 0.16);
          ctx.strokeStyle = `rgba(${tint.r - 40},${tint.g - 40},${tint.b - 40},0.22)`;
          ctx.lineWidth = Math.max(0.75, 0.85 * this.BS);
          ctx.lineCap = 'round';
          ctx.stroke();
        }

        if (showSpore) {
          // Authentic phase-bright refractile endospore oval
          const sx = c.sporeOffset * halfLen;
          const sRx = Math.max(2.2, (halfLen * 2) * c.sporeLenFrac);
          const sRy = Math.max(1.8, rad * c.sporeWidFrac);
          ctx.beginPath();
          ctx.ellipse(sx, 0, sRx, sRy, 0, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(62, 70, 76, 0.58)';
          ctx.lineWidth = Math.max(1.05, 1.2 * this.BS);
          ctx.stroke();
          ctx.beginPath();
          ctx.ellipse(sx, 0, Math.max(1.2, sRx - 1.1), Math.max(1.0, sRy - 1.1), 0, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(236, 245, 252, 0.80)';
          ctx.lineWidth = 0.6;
          ctx.stroke();
        } else {
          // Faint internal nucleoid lobes (segregate smoothly during division)
          ctx.fillStyle = `rgba(${tint.r - 10},${tint.g - 10},${tint.b - 10},0.18)`;
          if (pinch > 0.24 || c.nucleoidCount === 2) {
            const off = halfLen * 0.42;
            const rX = Math.max(1.2, halfLen * 0.24);
            const rY = rad * 0.36;
            ctx.beginPath();
            ctx.ellipse(-off, 0, rX, rY, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(off, 0, rX, rY, 0, 0, Math.PI * 2);
            ctx.fill();
          } else if (c.nucleoidCount === 1) {
            ctx.beginPath();
            ctx.ellipse(0, 0, Math.max(1.5, halfLen * 0.48), rad * 0.38, 0, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Scattered micro-granules
        ctx.fillStyle = `rgba(${tint.r - 30},${tint.g - 30},${tint.b - 30},0.22)`;
        const granMax = Math.max(1.2, halfLen * 0.72);
        for (let g = 0; g < c.granules.length; g++) {
          const gr = c.granules[g];
          const gx = gr.fx * granMax;
          if (showSpore && Math.abs(gx - c.sporeOffset * halfLen) < halfLen * 0.26) continue;
          ctx.beginPath();
          ctx.arc(gx, gr.fy * rad, gr.r, 0, Math.PI * 2);
          ctx.fill();
        }

        // Delicate central septum furrow during division
        if (pinch > 0.16) {
          const sepAlpha = clamp((pinch - 0.16) / 0.84, 0, 1) * 0.42;
          const halfH = Math.max(0.6, rad - waist);
          ctx.beginPath();
          ctx.moveTo(0, -halfH);
          ctx.lineTo(0, halfH);
          ctx.strokeStyle = `rgba(68, 76, 82, ${sepAlpha})`;
          ctx.lineWidth = Math.max(0.8, 0.95 * this.BS);
          ctx.stroke();
        }
      }

      draw() {
        this.computeLayout();
        const n = this.cells.length;

        // Draw flush pole-to-pole boxcar bacilli along the top-right organic curve (zero air gaps)
        for (let i = 0; i < n; i++) {
          const c = this.cells[i];
          const slot = this.cellLayout[i];
          const pinch = (c === this.dividingCell && this.divideProgress > 0.38)
            ? easeInOutSine(clamp((this.divideProgress - 0.38) / 0.62, 0, 1))
            : 0;
          ctx.save();
          ctx.translate(slot.x, slot.y);
          ctx.rotate(slot.angle);
          this.drawBacillusBody(c, slot.len * 0.5, pinch, i === 0, i === n - 1);
          ctx.restore();
        }
      }
    }

    // Offscreen-cached Bacillus parallel-bundle & crisscrossing raft cluster (bottom-left corner)
    // Pre-rendered once per init/resize/dpr into 2 tiny offscreen sprites (~0.05ms per frame).
    const RAFT_TINTS = [
      { r: 102, g: 114, b: 128 }, // muted slate
      { r: 112, g: 114, b: 138 }, // soft indigo-grey
      { r: 108, g: 126, b: 118 }, // sage-grey
      { r: 138, g: 118, b: 126 }, // dusty-rose-stone
    ];

    function makeSeededRand(seed) {
      let s = seed >>> 0;
      return function () {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    class BottomLeftBacillusRaft {
      constructor() {
        this.backCanvas = null;
        this.frontCanvas = null;
        this.spriteW = 0;
        this.spriteH = 0;
        this.builtW = 0;
        this.builtH = 0;
        this.builtDpr = 0;
        this.phase = 0;
        this.rodCount = 0;
        this.rebuild();
      }

      drawBoxcarRod(octx, len, wid, tint, alpha, rng, bs, isFirst, isLast) {
        const hasSpore = rng() < 0.27;
        const swell = hasSpore ? 0.55 * bs : 0;
        const halfL = len * 0.5;
        const halfW = wid * 0.5 + swell;
        // Flatter squared-off boxcar caps on touching linked ends; gentler rounding on free ends
        const rL = Math.min(isFirst ? halfW * 0.72 : halfW * 0.34, len * 0.22);
        const rR = Math.min(isLast ? halfW * 0.72 : halfW * 0.34, len * 0.22);

        const traceBoxcar = () => {
          octx.beginPath();
          octx.moveTo(-halfL + rL, -halfW);
          octx.lineTo(halfL - rR, -halfW);
          octx.quadraticCurveTo(halfL, -halfW, halfL, -halfW + rR);
          octx.lineTo(halfL, halfW - rR);
          octx.quadraticCurveTo(halfL, halfW, halfL - rR, halfW);
          octx.lineTo(-halfL + rL, halfW);
          octx.quadraticCurveTo(-halfL, halfW, -halfL, halfW - rL);
          octx.lineTo(-halfL, -halfW + rL);
          octx.quadraticCurveTo(-halfL, -halfW, -halfL + rL, -halfW);
          octx.closePath();
        };

        // Layered frosted base + soft watercolor pigment wash (airy, never opaque dark purple)
        traceBoxcar();
        octx.fillStyle = `rgba(255, 255, 255, ${0.48 * alpha})`;
        octx.fill();
        const wash = (0.08 + rng() * 0.075) * alpha;
        octx.fillStyle = `rgba(${tint.r},${tint.g},${tint.b},${wash})`;
        octx.fill();

        // Crisp delicate boxcar border
        octx.strokeStyle = `rgba(${tint.r - 32},${tint.g - 32},${tint.b - 32},${(0.30 + rng() * 0.16) * alpha})`;
        octx.lineWidth = Math.max(0.7, (0.76 + rng() * 0.16) * bs);
        octx.stroke();

        // Shared septal contact line on linked junction
        if (!isLast) {
          octx.beginPath();
          octx.moveTo(halfL, -halfW * 0.76);
          octx.lineTo(halfL, halfW * 0.76);
          octx.strokeStyle = `rgba(${tint.r - 36},${tint.g - 36},${tint.b - 36},${0.36 * alpha})`;
          octx.lineWidth = Math.max(0.75, 0.88 * bs);
          octx.stroke();
        }

        if (hasSpore) {
          // Authentic phase-bright refractile endospore oval
          const sRoll = rng();
          const sx = (sRoll < 0.34 ? -0.32 : (sRoll < 0.68 ? 0.32 : 0)) * halfL;
          const sRx = Math.max(1.6, len * (0.15 + rng() * 0.06));
          const sRy = Math.max(1.25, (halfW) * (0.58 + rng() * 0.12));
          octx.beginPath();
          octx.ellipse(sx, 0, sRx, sRy, 0, 0, Math.PI * 2);
          octx.fillStyle = `rgba(255, 255, 255, ${0.94 * alpha})`;
          octx.fill();
          octx.strokeStyle = `rgba(62, 70, 76, ${0.58 * alpha})`;
          octx.lineWidth = Math.max(0.95, 1.12 * bs);
          octx.stroke();
          octx.beginPath();
          octx.ellipse(sx, 0, Math.max(0.9, sRx - 0.85), Math.max(0.75, sRy - 0.85), 0, 0, Math.PI * 2);
          octx.strokeStyle = `rgba(236, 245, 252, ${0.72 * alpha})`;
          octx.lineWidth = 0.5;
          octx.stroke();
        } else {
          // Subtle axial lumen highlight or 1–2 whisper-faint nucleoid ovals
          const detailRoll = rng();
          if (detailRoll < 0.45) {
            octx.beginPath();
            octx.moveTo(-halfL * 0.56, 0);
            octx.lineTo(halfL * 0.56, 0);
            octx.strokeStyle = `rgba(255, 255, 255, ${0.28 * alpha})`;
            octx.lineWidth = Math.max(0.6, wid * 0.22);
            octx.stroke();
          } else if (detailRoll < 0.85) {
            octx.fillStyle = `rgba(${tint.r - 12},${tint.g - 12},${tint.b - 12},${0.15 * alpha})`;
            const lobes = rng() < 0.5 ? 1 : 2;
            if (lobes === 1) {
              octx.beginPath();
              octx.ellipse((rng() - 0.5) * halfL * 0.35, 0, Math.max(1.2, halfL * 0.28), Math.max(0.8, halfW * 0.44), 0, 0, Math.PI * 2);
              octx.fill();
            } else {
              const off = halfL * 0.38;
              octx.beginPath();
              octx.ellipse(-off, 0, Math.max(1.0, halfL * 0.19), Math.max(0.8, halfW * 0.42), 0, 0, Math.PI * 2);
              octx.fill();
              octx.beginPath();
              octx.ellipse(off, 0, Math.max(1.0, halfL * 0.19), Math.max(0.8, halfW * 0.42), 0, 0, Math.PI * 2);
              octx.fill();
            }
          }
        }
      }

      drawChainOn(octx, startX, startY, angle, count, baseLen, baseWid, bendPerStep, tint, baseAlpha, rng, bs, spriteW, spriteH) {
        let x = startX;
        let y = startY;
        let a = angle;
        const cornerX = 0;
        const cornerY = spriteH;
        const maxReach = Math.hypot(spriteW * 0.92, spriteH * 0.92);

        for (let i = 0; i < count; i++) {
          const len = baseLen * (0.84 + rng() * 0.32);
          const wid = baseWid * (0.90 + rng() * 0.20);
          const cx = x + Math.cos(a) * (len * 0.5);
          const cy = y + Math.sin(a) * (len * 0.5);
          const distNorm = clamp(Math.hypot(cx - cornerX, cy - cornerY) / Math.max(maxReach, 1), 0, 1);
          const alpha = baseAlpha * (1 - 0.50 * distNorm * distNorm);

          if (alpha > 0.14) {
            octx.save();
            octx.translate(cx, cy);
            octx.rotate(a);
            this.drawBoxcarRod(octx, len, wid, tint, alpha, rng, bs, i === 0, i === count - 1);
            octx.restore();
            this.rodCount++;
          }

          // Zero air gap: adjacent rods touch strictly pole-to-pole
          x += Math.cos(a) * len;
          y += Math.sin(a) * len;
          a += bendPerStep + (rng() - 0.5) * 0.04;
        }
      }

      drawBundleOn(octx, spec, tint, rng, bs, sw, sh) {
        const perpX = -Math.sin(spec.angle);
        const perpY = Math.cos(spec.angle);
        const count = spec.chains;
        for (let i = 0; i < count; i++) {
          const offsetIdx = i - (count - 1) * 0.5;
          const laneSpacing = spec.wid * (1.06 + rng() * 0.20);
          const stagger = (rng() - 0.5) * 14 * bs;
          const sx = spec.sx * sw + perpX * offsetIdx * laneSpacing + Math.cos(spec.angle) * stagger;
          const sy = spec.sy * sh + perpY * offsetIdx * laneSpacing + Math.sin(spec.angle) * stagger;
          const chainTint = rng() < 0.75 ? tint : RAFT_TINTS[Math.floor(rng() * RAFT_TINTS.length)];
          const chainAlpha = spec.alpha * (0.86 + rng() * 0.16);
          const rods = Math.max(2, spec.rods + Math.floor((rng() - 0.4) * 2));
          this.drawChainOn(
            octx,
            sx,
            sy,
            spec.angle + (rng() - 0.5) * 0.045,
            rods,
            spec.len,
            spec.wid,
            spec.bend,
            chainTint,
            chainAlpha,
            rng,
            bs,
            sw,
            sh
          );
        }
      }

      rebuild() {
        const isNarrow = width < 768;
        const bs = clamp(isNarrow ? 0.80 : (config.baseScale / 0.64), 0.68, 1.2);
        const sw = Math.round(isNarrow ? Math.min(width * 0.62, 270) : Math.min(width * 0.34, 490));
        const sh = Math.round(isNarrow ? Math.min(height * 0.32, 270) : Math.min(height * 0.42, 380));
        this.spriteW = sw;
        this.spriteH = sh;
        this.builtW = width;
        this.builtH = height;
        this.builtDpr = dpr;
        this.rodCount = 0;

        const createLayer = () => {
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(sw * dpr));
          c.height = Math.max(1, Math.round(sh * dpr));
          const o = c.getContext('2d');
          if (o) o.setTransform(dpr, 0, 0, dpr, 0, 0);
          return { c, o };
        };

        const back = createLayer();
        const front = createLayer();
        this.backCanvas = back.c;
        this.frontCanvas = front.c;
        if (!back.o || !front.o) return;

        const rng = makeSeededRand(isNarrow ? 104729 : 81913);

        // Soft corner-anchored radial smear backglow (whisper-faint watercolor mat under dense rafts)
        const bgGrad = back.o.createRadialGradient(0, sh - 22, 8, 0, sh - 22, Math.max(sw, sh) * 0.68);
        bgGrad.addColorStop(0, 'rgba(112, 118, 134, 0.068)');
        bgGrad.addColorStop(0.55, 'rgba(112, 124, 128, 0.025)');
        bgGrad.addColorStop(1, 'rgba(112, 124, 128, 0)');
        back.o.fillStyle = bgGrad;
        back.o.fillRect(0, 0, sw, sh);

        // Back layer: 5 overlapping crisscrossing parallel rafts + 4 loose chains (~50% richer)
        const backBundles = [
          { sx: -0.02, sy: 0.84, angle: -1.18, chains: 4, rods: 4, len: 20 * bs, wid: 4.5 * bs, bend: 0.05, alpha: 0.66 },
          { sx: 0.04, sy: 0.90, angle: -0.56, chains: 5, rods: 4, len: 19 * bs, wid: 4.8 * bs, bend: 0.04, alpha: 0.72 },
          { sx: -0.03, sy: 0.66, angle: 0.22, chains: 3, rods: 4, len: 18 * bs, wid: 4.4 * bs, bend: -0.05, alpha: 0.58 },
          { sx: 0.14, sy: 0.78, angle: -0.88, chains: 3, rods: 4, len: 19 * bs, wid: 4.6 * bs, bend: 0.06, alpha: 0.60 },
          { sx: 0.02, sy: 0.54, angle: -0.26, chains: 3, rods: 3, len: 18 * bs, wid: 4.2 * bs, bend: -0.04, alpha: 0.52 },
        ];
        for (let i = 0; i < backBundles.length; i++) {
          this.drawBundleOn(back.o, backBundles[i], RAFT_TINTS[i % RAFT_TINTS.length], rng, bs, sw, sh);
        }
        this.drawChainOn(back.o, 0.12 * sw, 0.76 * sh, -1.04, 4, 21 * bs, 4.4 * bs, 0.07, RAFT_TINTS[1], 0.60, rng, bs, sw, sh);
        this.drawChainOn(back.o, 0.22 * sw, 0.84 * sh, -0.24, 4, 22 * bs, 4.6 * bs, -0.05, RAFT_TINTS[2], 0.62, rng, bs, sw, sh);
        this.drawChainOn(back.o, 0.06 * sw, 0.42 * sh, 0.42, 4, 19 * bs, 4.3 * bs, -0.06, RAFT_TINTS[0], 0.52, rng, bs, sw, sh);
        this.drawChainOn(back.o, 0.30 * sw, 0.74 * sh, -0.70, 3, 20 * bs, 4.5 * bs, 0.05, RAFT_TINTS[3], 0.54, rng, bs, sw, sh);

        // Front layer: 3 crisp contrasting parallel rafts + 6 fanning loose chains + 10 stray outer rods
        const frontBundles = [
          { sx: -0.01, sy: 0.78, angle: -0.78, chains: 4, rods: 4, len: 21 * bs, wid: 5.0 * bs, bend: -0.04, alpha: 0.92 },
          { sx: 0.10, sy: 0.88, angle: -0.18, chains: 4, rods: 4, len: 22 * bs, wid: 5.2 * bs, bend: 0.03, alpha: 0.88 },
          { sx: 0.03, sy: 0.62, angle: -0.44, chains: 3, rods: 4, len: 20 * bs, wid: 4.8 * bs, bend: 0.05, alpha: 0.80 },
        ];
        for (let i = 0; i < frontBundles.length; i++) {
          this.drawBundleOn(front.o, frontBundles[i], RAFT_TINTS[(i + 1) % RAFT_TINTS.length], rng, bs, sw, sh);
        }
        this.drawChainOn(front.o, 0.04 * sw, 0.54 * sh, -0.92, 4, 19 * bs, 4.4 * bs, 0.08, RAFT_TINTS[0], 0.74, rng, bs, sw, sh);
        this.drawChainOn(front.o, 0.18 * sw, 0.70 * sh, -0.46, 4, 21 * bs, 4.7 * bs, -0.07, RAFT_TINTS[3], 0.76, rng, bs, sw, sh);
        this.drawChainOn(front.o, 0.28 * sw, 0.80 * sh, 0.12, 3, 20 * bs, 4.5 * bs, 0.05, RAFT_TINTS[2], 0.72, rng, bs, sw, sh);
        this.drawChainOn(front.o, 0.02 * sw, 0.36 * sh, 0.34, 3, 18 * bs, 4.2 * bs, 0.09, RAFT_TINTS[1], 0.64, rng, bs, sw, sh);
        this.drawChainOn(front.o, 0.26 * sw, 0.60 * sh, -0.78, 3, 19 * bs, 4.4 * bs, -0.06, RAFT_TINTS[0], 0.66, rng, bs, sw, sh);
        this.drawChainOn(front.o, 0.38 * sw, 0.74 * sh, -0.20, 3, 20 * bs, 4.6 * bs, 0.04, RAFT_TINTS[2], 0.64, rng, bs, sw, sh);

        // 10 stray radiating single/double rods softening the outer fringe
        const strays = [
          { x: 0.10, y: 0.26, a: -1.12, n: 1 },
          { x: 0.22, y: 0.38, a: -0.64, n: 2 },
          { x: 0.34, y: 0.54, a: -0.38, n: 1 },
          { x: 0.44, y: 0.66, a: 0.22, n: 2 },
          { x: 0.56, y: 0.76, a: -0.14, n: 1 },
          { x: 0.40, y: 0.42, a: 0.86, n: 1 },
          { x: 0.18, y: 0.20, a: 0.48, n: 2 },
          { x: 0.48, y: 0.56, a: -0.82, n: 1 },
          { x: 0.62, y: 0.84, a: 0.08, n: 2 },
          { x: 0.06, y: 0.16, a: -0.32, n: 1 },
        ];
        for (let i = 0; i < strays.length; i++) {
          const st = strays[i];
          this.drawChainOn(
            front.o,
            st.x * sw,
            st.y * sh,
            st.a,
            st.n,
            (15 + rng() * 9) * bs,
            (3.9 + rng() * 1.4) * bs,
            (rng() - 0.5) * 0.12,
            RAFT_TINTS[i % RAFT_TINTS.length],
            0.56,
            rng,
            bs,
            sw,
            sh
          );
        }
      }

      update(deltaTime) {
        if (width !== this.builtW || height !== this.builtH || dpr !== this.builtDpr) {
          this.rebuild();
        }
        if (!reducedMotion) {
          this.phase += deltaTime * 0.0042; // Calm ~25s breathing sway
        }
      }

      draw() {
        if (!this.backCanvas || !this.frontCanvas) return;
        const sw = this.spriteW;
        const sh = this.spriteH;
        const anchorX = 0;
        const anchorY = height;

        // Back layer: subtle out-of-phase pivot around bottom-left corner
        const p = this.phase;
        ctx.save();
        ctx.translate(anchorX + (reducedMotion ? 0 : Math.sin(p) * 2.2), anchorY + (reducedMotion ? 0 : Math.cos(p * 0.82) * 1.8));
        if (!reducedMotion) ctx.rotate(Math.sin(p * 0.9) * 0.0045);
        ctx.drawImage(this.backCanvas, -6, -sh + 6, sw, sh);
        ctx.restore();

        // Front layer: gentle differential shift gives living depth at ~0.05ms cost
        ctx.save();
        ctx.translate(anchorX + (reducedMotion ? 0 : Math.sin(p * 1.18 + 1.4) * 2.8), anchorY + (reducedMotion ? 0 : Math.cos(p * 0.96 + 0.9) * 2.2));
        if (!reducedMotion) ctx.rotate(Math.cos(p * 1.05 + 0.7) * 0.0055);
        ctx.drawImage(this.frontCanvas, -6, -sh + 6, sw, sh);
        ctx.restore();
      }

      dispose() {
        this.backCanvas = null;
        this.frontCanvas = null;
      }
    }

    // Mouse-only pointer tracking so mobile touch scrolling stays effortless
    let mouseX = null;
    let mouseY = null;
    let mouseActive = false;
    let mouseLastMoved = 0;

    function onPointerMove(e) {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      mouseX = e.clientX;
      mouseY = e.clientY;
      mouseActive = true;
      mouseLastMoved = performance.now();
    }

    function onPointerLeave() {
      mouseActive = false;
      mouseX = null;
      mouseY = null;
    }

    function dropNutrientCluster(x, y) {
      const currentObstacles = getObstacles(false);
      if (isInsideObstacle(x, y, currentObstacles, 6)) return;

      const accent = foodPalette[Math.floor(Math.random() * foodPalette.length)];
      spawnRipple(x, y, 78, accent, 0.26, 0.95, 1.2, 0);
      spawnRipple(x, y, 52, { r: 95, g: 110, b: 120 }, 0.20, 0.85, 1.0, 10);

      if (nutrientClusters.length >= MAX_CLUSTERS) nutrientClusters.shift();
      nutrientClusters.push({ x, y, life: 400, maxLife: 400 });

      let existingClusterCount = 0;
      for (let i = 0; i < foodParticles.length; i++) {
        if (foodParticles[i].isClusterFood && !foodParticles[i].eaten && !foodParticles[i].engulfing) {
          existingClusterCount++;
        }
      }
      const addCount = 5;
      while (existingClusterCount + addCount > MAX_CLUSTER_FOOD) {
        const idx = foodParticles.findIndex(f => f.isClusterFood && !f.engulfing);
        if (idx === -1) break;
        foodParticles[idx].eaten = true;
        foodParticles.splice(idx, 1);
        existingClusterCount--;
      }

      for (let i = 0; i < addCount; i++) {
        const a = (i / addCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.55;
        const speed = 0.55 + Math.random() * 0.85;
        const startDist = 6 + Math.random() * 10;
        const fx = clamp(x + Math.cos(a) * startDist, 18, width - 18);
        const fy = clamp(y + Math.sin(a) * startDist, 18, height - 18);
        if (isInsideObstacle(fx, fy, currentObstacles, 12)) continue;
        const dotRgb = foodPalette[(Math.floor(Math.random() * foodPalette.length) + i) % foodPalette.length];
        const pellet = new FoodParticle(fx, fy, dotRgb, true);
        pellet.vx = Math.cos(a) * speed;
        pellet.vy = Math.sin(a) * speed;
        foodParticles.push(pellet);
      }
    }

    function onClick(e) {
      if (typeof e.button === 'number' && e.button !== 0) return;
      const target = e.target;
      if (target && typeof target.closest === 'function') {
        if (target.closest('a, button, input, textarea, select, label, .bio-box, [role="button"]')) {
          return;
        }
      }
      dropNutrientCluster(e.clientX, e.clientY);
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('mouseleave', onPointerLeave, { passive: true });
    window.addEventListener('click', onClick, { passive: true });
    window.addEventListener('resize', resizeCanvas, { passive: true });
    window.addEventListener('scroll', markObstaclesDirty, { passive: true });

    // Initialize ecosystem: 1 hero phagocyte + 3 dainty wandering flagellates
    const initialObstacles = getObstacles(true);
    const hero = new HeroPhagocyte(initialObstacles);

    const backgroundFoodParticles = Array.from(
      { length: config.backgroundFoodCount },
      () => new BackgroundFoodParticle()
    );

    function spawnFoodAwayFrom(obstacles) {
      for (let attempt = 0; attempt < 55; attempt++) {
        const pt = pickOpenPoint(obstacles, 28, 36, hero.x, hero.y, 110);
        if (!isInsideObstacle(pt.x, pt.y, obstacles, 28)) {
          return new FoodParticle(pt.x, pt.y);
        }
      }
      return null;
    }

    const foodParticles = [];
    for (let i = 0; i < config.foodParticleCount; i++) {
      const candidate = spawnFoodAwayFrom(initialObstacles);
      if (candidate) foodParticles.push(candidate);
    }

    const flagellateTints = [ACCENTS.amber, ACCENTS.teal, ACCENTS.blue];
    const flagellates = [];
    for (let i = 0; i < flagellateTints.length; i++) {
      const pt = pickOpenPoint(initialObstacles, 34 * CS, 74, hero.x, hero.y, 120);
      flagellates.push(new GrazingFlagellate(pt.x, pt.y, flagellateTints[i], i));
    }

    const bacilliArch = new BacilliArch();
    const bottomLeftCluster = new BottomLeftBacillusRaft();

    let rafId = null;
    let destroyed = false;
    let lastTime = performance.now();

    function animate(currentTime) {
      if (destroyed) return;
      const deltaTime = clamp((currentTime - lastTime) / 16.6667, 0.05, 2.0);
      lastTime = currentTime;

      ctx.clearRect(0, 0, width, height);
      const currentObstacles = getObstacles(false);

      for (let i = nutrientClusters.length - 1; i >= 0; i--) {
        nutrientClusters[i].life -= deltaTime;
        if (nutrientClusters[i].life <= 0) nutrientClusters.splice(i, 1);
      }

      let ambientCount = 0;
      for (let i = foodParticles.length - 1; i >= 0; i--) {
        const food = foodParticles[i];
        if (food.eaten) {
          if (food.isClusterFood) {
            foodParticles.splice(i, 1);
          } else {
            const replacement = spawnFoodAwayFrom(currentObstacles);
            if (replacement) {
              foodParticles[i] = replacement;
              ambientCount++;
            } else {
              foodParticles.splice(i, 1);
            }
          }
          continue;
        }
        if (!food.isClusterFood) {
          ambientCount++;
          if (!food.engulfing && isInsideObstacle(food.x, food.y, currentObstacles, 26)) {
            const replacement = spawnFoodAwayFrom(currentObstacles);
            if (replacement) {
              if (hero.currentTarget === food) hero.currentTarget = null;
              foodParticles[i] = replacement;
            }
          }
        }
      }
      while (ambientCount < config.foodParticleCount) {
        const extra = spawnFoodAwayFrom(currentObstacles);
        if (!extra) break;
        foodParticles.push(extra);
        ambientCount++;
      }

      const timeSec = currentTime * 0.001;
      for (let i = 0; i < backgroundFoodParticles.length; i++) {
        const bg = backgroundFoodParticles[i];
        bg.update(timeSec, deltaTime);
        bg.draw();
      }

      updateAndDrawRipples(deltaTime);

      for (let i = 0; i < foodParticles.length; i++) {
        const food = foodParticles[i];
        food.update(timeSec, deltaTime);
        food.draw();
      }

      bacilliArch.update(deltaTime);
      bacilliArch.draw();

      bottomLeftCluster.update(deltaTime);
      bottomLeftCluster.draw();

      for (let i = 0; i < flagellates.length; i++) {
        flagellates[i].update(hero, flagellates, currentObstacles, currentTime, deltaTime);
        flagellates[i].draw();
      }

      hero.update(foodParticles, flagellates, currentObstacles, currentTime, deltaTime);
      hero.draw();

      rafId = requestAnimationFrame(animate);
    }

    rafId = requestAnimationFrame(animate);

    const destroy = () => {
      destroyed = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('mouseleave', onPointerLeave);
      window.removeEventListener('click', onClick);
      window.removeEventListener('resize', resizeCanvas);
      window.removeEventListener('scroll', markObstaclesDirty);
      if (reducedMotionQuery) {
        if (typeof reducedMotionQuery.removeEventListener === 'function') {
          reducedMotionQuery.removeEventListener('change', onReducedMotionChange);
        } else if (typeof reducedMotionQuery.removeListener === 'function') {
          reducedMotionQuery.removeListener(onReducedMotionChange);
        }
      }
      bottomLeftCluster.dispose();
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
      if (canvas._microbeCleanup === destroy) canvas._microbeCleanup = null;
    };

    canvas._microbeCleanup = destroy;

    return {
      destroy,
      refreshObstacles: markObstaclesDirty,
    };
  }

  window.MICROBE_VARIANTS = window.MICROBE_VARIANTS || {};
  window.MICROBE_VARIANTS['colony-ecosystem'] = {
    id: 'colony-ecosystem',
    label: '04 Micro Colony',
    tagline: 'A calm phagocyte, three wandering flagellates, and a slowly dividing bacilli arch.',
    hint: 'Hover to drift flagellates · click open space to drop nutrients',
    init: initColonyEcosystem,
  };
  window.initMicrobeAnimation = initColonyEcosystem;

  function autoInitMicrobeIfConfigured() {
    if (window.MICROBE_LAB_MODE) return;
    if (!document.body || !document.body.hasAttribute('data-auto-init-microbe')) return;
    const config = {};
    if (document.body.hasAttribute('data-microbe-obstacles')) {
      config.obstacleSelectors = document.body.getAttribute('data-microbe-obstacles').split(',');
    }
    if (document.body.hasAttribute('data-microbe-food-count')) {
      config.foodParticleCount = parseInt(document.body.getAttribute('data-microbe-food-count'), 10);
    }
    if (document.body.hasAttribute('data-microbe-background-food-count')) {
      config.backgroundFoodCount = parseInt(document.body.getAttribute('data-microbe-background-food-count'), 10);
    }
    if (document.body.hasAttribute('data-microbe-spawn-x')) {
      config.microbeSpawnX = parseFloat(document.body.getAttribute('data-microbe-spawn-x'));
    }
    if (document.body.hasAttribute('data-microbe-spawn-y')) {
      config.microbeSpawnY = parseFloat(document.body.getAttribute('data-microbe-spawn-y'));
    }
    window._microbeController = initColonyEcosystem(config);
  }

  if (!window.MICROBE_LAB_MODE) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', autoInitMicrobeIfConfigured);
    } else {
      autoInitMicrobeIfConfigured();
    }
  }
})();
