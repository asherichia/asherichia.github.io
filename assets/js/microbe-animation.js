/**
 * Microbe Canvas Animation
 * Smooth, HiDPI phagocytic microbe background animation with:
 * - Strict local-space mouth capture (food never enters sideways/through body)
 * - Soft fluid deflection when the microbe brushes past food with its flank
 * - 2-stage phagocytosis: pseudopod cup wraps at mouth -> swallows down midline -> phagosome
 * - Coherent travelling membrane waves & midpoint quadratic Bezier contours
 * - Cached obstacle rects (no per-frame layout thrashing) & pre-parsed colors
 */

function initMicrobeAnimation(options = {}) {
  const canvas = document.getElementById('canvas');
  if (!canvas) {
    console.warn('Canvas element with id "canvas" not found');
    return null;
  }

  if (typeof canvas._microbeCleanup === 'function') {
    canvas._microbeCleanup();
  }

  const ctx = canvas.getContext('2d');
  const reducedMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  // Configuration options with defaults
  const config = {
    foodParticleCount: options.foodParticleCount || 80,
    backgroundFoodCount: options.backgroundFoodCount || 65,
    obstacleSelectors: options.obstacleSelectors || ['.header-section', '.post-card', '.blog-article'],
    microbeSpawnX: options.microbeSpawnX !== undefined ? options.microbeSpawnX : 0.2,
    microbeSpawnY: options.microbeSpawnY !== undefined ? options.microbeSpawnY : 0.5,
    microbeScale: options.microbeScale !== undefined
      ? options.microbeScale
      : (window.innerWidth < 768 ? 0.48 : 0.64),
  };
  const S = config.microbeScale;

  // Obstacle cache (prevents calling getBoundingClientRect every single frame)
  let cachedObstacles = [];
  let obstaclesDirty = true;
  let lastObstacleRefresh = 0;

  function markObstaclesDirty() {
    obstaclesDirty = true;
  }

  function getObstacles(force = false, now = performance.now()) {
    if (force || obstaclesDirty || now - lastObstacleRefresh > 450) {
      const next = [];
      config.obstacleSelectors.forEach(selector => {
        const trimmed = selector.trim();
        if (!trimmed) return;
        document.querySelectorAll(trimmed).forEach(el => {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            next.push({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
          }
        });
      });
      cachedObstacles = next;
      obstaclesDirty = false;
      lastObstacleRefresh = now;
    }
    return cachedObstacles;
  }

  function resizeCanvas() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    markObstaclesDirty();
  }
  resizeCanvas();

  // Pointer tracking on window so tracking stays smooth across cards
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

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('mouseleave', onPointerLeave, { passive: true });
  window.addEventListener('resize', resizeCanvas, { passive: true });
  window.addEventListener('scroll', markObstaclesDirty, { passive: true });

  // Math & curve helpers
  function clamp(val, min, max) {
    return val < min ? min : (val > max ? max : val);
  }

  function normalizeAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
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
    const firstMidX = (points[n - 1].x + points[0].x) * 0.5;
    const firstMidY = (points[n - 1].y + points[0].y) * 0.5;
    ctx.beginPath();
    ctx.moveTo(firstMidX, firstMidY);
    for (let i = 0; i < n; i++) {
      const p = points[i];
      const next = points[(i + 1) % n];
      const midX = (p.x + next.x) * 0.5;
      const midY = (p.y + next.y) * 0.5;
      ctx.quadraticCurveTo(p.x, p.y, midX, midY);
    }
    ctx.closePath();
  }

  // Pre-parsed muted palette aligned with site accents
  const foodPalette = [
    { r: 196, g: 118, b: 142, a: 0.85 }, // muted pink
    { r: 104, g: 152, b: 186, a: 0.85 }, // muted blue
    { r: 192, g: 162, b: 102, a: 0.85 }, // muted amber
    { r: 116, g: 162, b: 112, a: 0.85 }, // muted green
    { r: 92,  g: 156, b: 152, a: 0.85 }, // muted teal
  ];

  function drawFoodDot(x, y, size, rgb, hollow, opacityMultiplier) {
    const alpha = clamp(rgb.a * opacityMultiplier, 0, 1);
    if (alpha <= 0.01) return;

    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    if (hollow) {
      ctx.strokeStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
      ctx.lineWidth = 2.0;
      ctx.stroke();
    } else {
      ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(0,0,0,${0.22 * opacityMultiplier})`;
      ctx.lineWidth = 1.0;
      ctx.stroke();
    }
  }

  function isInsideObstacle(x, y, obstacles, padding = 20) {
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (x > obs.x - padding &&
          x < obs.x + obs.width + padding &&
          y > obs.y - padding &&
          y < obs.y + obs.height + padding) {
        return true;
      }
    }
    return false;
  }

  class Microbe {
    constructor() {
      this.x = width * config.microbeSpawnX;
      this.y = height * config.microbeSpawnY;
      this.width = 142 * S;
      this.height = 82 * S;
      this.rx = this.width / 2;
      this.ry = this.height / 2;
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
        x: -32 * S,
        y: 0,
        radius: 20 * S,
        pulse: 0,
        pulseVel: 0,
        particles: [],
      };

      this.flagella = [];
      const numFlagella = 4;
      const arcSpread = Math.PI * 0.42;
      for (let i = 0; i < numFlagella; i++) {
        const baseAngle = Math.PI + (i / (numFlagella - 1) - 0.5) * arcSpread;
        this.flagella.push({
          angle: baseAngle + (Math.random() - 0.5) * 0.08,
          length: (24 + Math.random() * 10) * S,
          phase: Math.random() * Math.PI * 2,
          speed: 0.1 + Math.random() * 0.04,
          amp: (3.2 + Math.random() * 1.4) * S,
        });
      }

      this.cytoplasmicDots = [];
      for (let i = 0; i < 18; i++) {
        let dotX = 0;
        let dotY = 0;
        for (let tries = 0; tries < 50; tries++) {
          const a = Math.random() * Math.PI * 2;
          const rX = (0.18 + Math.random() * 0.65) * (this.rx - 10 * S);
          const rY = (0.18 + Math.random() * 0.65) * (this.ry - 10 * S);
          dotX = Math.cos(a) * rX;
          dotY = Math.sin(a) * rY;
          const dPhago = Math.hypot(dotX - this.phagosome.x, dotY - this.phagosome.y);
          const inMouth = dotX > this.rx - 28 * S && Math.abs(dotY) < 20 * S;
          if (dPhago > this.phagosome.radius + 7 * S && !inMouth) break;
        }
        this.cytoplasmicDots.push({
          baseX: dotX,
          baseY: dotY,
          x: dotX,
          y: dotY,
          size: (1.0 + Math.random() * 1.4) * S,
          phaseX: Math.random() * Math.PI * 2,
          phaseY: Math.random() * Math.PI * 2,
          speed: 0.5 + Math.random() * 0.6,
          drift: (1.0 + Math.random() * 1.4) * S,
        });
      }
    }

    toLocal(wx, wy) {
      const dx = wx - this.x;
      const dy = wy - this.y;
      const c = Math.cos(-this.angle);
      const s = Math.sin(-this.angle);
      return {
        x: dx * c - dy * s,
        y: dx * s + dy * c,
      };
    }

    // Strict anatomical mouth zone: particle must be touching/just ahead of the nose tip
    canEat(food) {
      if (food.eaten || food.engulfing) return false;
      const local = this.toLocal(food.x, food.y);
      return (
        local.x >= this.rx * 0.90 &&
        local.x <= this.rx + 10 * S &&
        Math.abs(local.y) <= this.ry * 0.22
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
        if (dist > 380) continue;

        // Strongly prefer food already ahead of the microbe
        const angleErr = Math.abs(normalizeAngle(Math.atan2(dy, dx) - this.angle));
        const score = dist + angleErr * 85;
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
      food.engulfProgress = 0;
      food.localX = local.x;
      food.localY = local.y;
      food.engulfScale = 1;

      // Pre-choose exact resting position in the phagosome (no pop on arrival)
      const destAngle = Math.random() * Math.PI * 2;
      const destR = Math.sqrt(Math.random()) * this.phagosome.radius * 0.6;

      this.bites.push({
        food,
        progress: 0,
        duration: 48, // ~0.8s at 60fps: calm, smooth, jelly-like swallow
        localStartX: Math.min(local.x, this.rx + 8 * S),
        localStartY: local.y,
        destX: Math.cos(destAngle) * destR,
        destY: Math.sin(destAngle) * destR,
      });

      this.currentTarget = null;
      this.targetPursuitTime = 0;
    }

    // Gently nudge uneaten food outward so it glides around the microbe's flank
    // instead of passing through the cell body.
    deflectSideFood(foodParticles, deltaTime) {
      const cosA = Math.cos(this.angle);
      const sinA = Math.sin(this.angle);
      const pad = 7 * S;

      for (let i = 0; i < foodParticles.length; i++) {
        const food = foodParticles[i];
        if (food.eaten || food.engulfing) continue;

        const local = this.toLocal(food.x, food.y);
        // Leave the mouth capture zone alone so the microbe can actually eat it!
        if (local.x > this.rx * 0.72 && Math.abs(local.y) < this.ry * 0.42) continue;

        const ex = local.x / (this.rx + pad);
        const ey = local.y / (this.ry + pad);
        const normDist = Math.hypot(ex, ey);
        if (normDist < 1.0) {
          const safeDist = Math.max(normDist, 0.05);
          const pushFrac = (1.0 - safeDist) * 0.55 * Math.min(deltaTime, 1.5);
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

    update(foodParticles, obstacles, now, deltaTime) {
      const speedScale = reducedMotion ? 0.35 : 1.0;
      const dt = deltaTime * speedScale;
      this.time += dt * 0.024;

      if (this.ignoredTimer > 0) {
        this.ignoredTimer -= dt;
        if (this.ignoredTimer <= 0) this.ignoredTarget = null;
      }

      const activelyEngulfing = this.bites.length > 0;
      const mouseStillActive = !reducedMotion &&
        mouseActive &&
        mouseX !== null &&
        mouseY !== null &&
        (now - mouseLastMoved) < 1200;

      let lookX = this.targetX;
      let lookY = this.targetY;

      // 1. Target selection
      if (mouseStillActive) {
        this.targetX = mouseX;
        this.targetY = mouseY;
        lookX = mouseX;
        lookY = mouseY;
        this.currentTarget = null;
        this.targetPursuitTime = 0;

        // While following the cursor, only eat food that passes squarely in front of the lips
        if (!activelyEngulfing) {
          for (let i = 0; i < foodParticles.length; i++) {
            const food = foodParticles[i];
            if (this.canEat(food)) {
              this.startBite(food);
              break;
            }
          }
        }
      } else {
        if (this.currentTarget &&
            (this.currentTarget.eaten ||
             this.currentTarget.engulfing ||
             Math.hypot(this.currentTarget.x - this.x, this.currentTarget.y - this.y) > 460 ||
             isInsideObstacle(this.currentTarget.x, this.currentTarget.y, obstacles, 20))) {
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

          // Keep a slight standoff along the approach vector until the nose lines up
          const dx = food.x - this.x;
          const dy = food.y - this.y;
          const dist = Math.hypot(dx, dy);
          const angErr = Math.abs(normalizeAngle(Math.atan2(dy, dx) - this.angle));

          if (!activelyEngulfing && this.canEat(food)) {
            this.startBite(food);
          } else if (angErr > 0.22 && dist < this.rx + 58 * S) {
            // Pause forward lunge while aligning nose squarely onto the food
            const backX = dx / Math.max(dist, 1);
            const backY = dy / Math.max(dist, 1);
            this.targetX = food.x - backX * (this.rx + 36 * S);
            this.targetY = food.y - backY * (this.rx + 36 * S);
          } else {
            this.targetX = food.x;
            this.targetY = food.y;
          }

          if (this.targetPursuitTime > 260) {
            this.ignoredTarget = food;
            this.ignoredTimer = 180;
            this.currentTarget = null;
            this.targetPursuitTime = 0;
          }
        } else if (!activelyEngulfing) {
          this.wanderCooldown -= dt;
          const distToWander = Math.hypot(this.targetX - this.x, this.targetY - this.y);
          if (this.wanderCooldown <= 0 || distToWander < 50) {
            const pad = 80;
            this.targetX = pad + Math.random() * Math.max(40, width - pad * 2);
            this.targetY = pad + Math.random() * Math.max(40, height - pad * 2);
            this.wanderCooldown = 160 + Math.random() * 140;
          }
          lookX = this.targetX;
          lookY = this.targetY;
        }
      }

      // 2. Smooth steering with gentle arrival slowdown
      const toX = this.targetX - this.x;
      const toY = this.targetY - this.y;
      const distToTarget = Math.hypot(toX, toY);

      const maxSpeed = activelyEngulfing ? 1.25 : (mouseStillActive ? 2.65 : 2.05);
      const arrivalRadius = 110;
      const desiredSpeed = distToTarget > 6
        ? maxSpeed * Math.min(1, distToTarget / arrivalRadius)
        : 0;

      if (distToTarget > 0.001) {
        const desiredVx = (toX / distToTarget) * desiredSpeed;
        const desiredVy = (toY / distToTarget) * desiredSpeed;
        const steerGain = activelyEngulfing ? 0.025 : 0.048;
        this.velocityX += (desiredVx - this.velocityX) * steerGain * dt;
        this.velocityY += (desiredVy - this.velocityY) * steerGain * dt;
      }

      // Soft viewport boundary push
      const edgePad = 60 * S;
      if (this.x < edgePad) this.velocityX += (edgePad - this.x) * 0.006 * dt;
      if (this.x > width - edgePad) this.velocityX -= (this.x - (width - edgePad)) * 0.006 * dt;
      if (this.y < edgePad) this.velocityY += (edgePad - this.y) * 0.006 * dt;
      if (this.y > height - edgePad) this.velocityY -= (this.y - (height - edgePad)) * 0.006 * dt;

      const damping = Math.pow(0.94, dt);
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

      // 3. Damped nose orientation toward look target
      const lookDx = lookX - this.x;
      const lookDy = lookY - this.y;
      const lookDist = Math.hypot(lookDx, lookDy);
      let desiredAngle = this.angle;
      if (lookDist > 12) {
        desiredAngle = Math.atan2(lookDy, lookDx);
      } else if (curSpeed > 0.15) {
        desiredAngle = Math.atan2(this.velocityY, this.velocityX);
      }

      const angleErr = normalizeAngle(desiredAngle - this.angle);
      const angGain = activelyEngulfing ? 0.0025 : 0.019;
      this.angularVelocity += angleErr * angGain * dt;
      this.angularVelocity *= Math.pow(0.76, dt);
      const maxAngVel = activelyEngulfing ? 0.010 : 0.072;
      this.angularVelocity = clamp(this.angularVelocity, -maxAngVel, maxAngVel);
      this.angle = normalizeAngle(this.angle + this.angularVelocity * dt);

      // 4. Keep non-target food outside the cell membrane
      this.deflectSideFood(foodParticles, dt);

      // 5. Continuous cubic Bezier swallow synced directly with lip geometry
      // Control points keep the food cradled strictly between the extending lips
      // at p=0..0.35, crossing inside the cup at p=0.35, and gliding to phagosome.
      for (let i = this.bites.length - 1; i >= 0; i--) {
        const bite = this.bites[i];
        bite.progress = Math.min(1, bite.progress + dt / bite.duration);
        const p = bite.progress;
        const u = easeInOutSine(p);
        const v = 1 - u;

        const p0x = bite.localStartX;
        const p0y = bite.localStartY;
        const p1x = this.rx - 18 * S;
        const p1y = bite.localStartY * 0.1;
        const p2x = this.rx * 0.06;
        const p2y = bite.destY * 0.2;
        const p3x = this.phagosome.x + bite.destX;
        const p3y = this.phagosome.y + bite.destY;

        bite.food.localX = v * v * v * p0x + 3 * v * v * u * p1x + 3 * v * u * u * p2x + u * u * u * p3x;
        bite.food.localY = v * v * v * p0y + 3 * v * v * u * p1y + 3 * v * u * u * p2y + u * u * u * p3y;
        bite.food.engulfScale = 1 - 0.16 * easeOutCubic(clamp((p - 0.5) / 0.5, 0, 1));
        bite.food.engulfProgress = p;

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

          const active = this.phagosome.particles.filter(item => !item.fadingOut);
          if (active.length > 14) active[0].fadingOut = true;

          this.phagosome.pulseVel += 0.032;
          this.bites.splice(i, 1);
        }
      }

      // 6. Phagosome spring pulse & contents
      const springForce = -this.phagosome.pulse * 0.14;
      this.phagosome.pulseVel = (this.phagosome.pulseVel + springForce * dt) * Math.pow(0.84, dt);
      this.phagosome.pulse += this.phagosome.pulseVel * dt;

      for (let i = this.phagosome.particles.length - 1; i >= 0; i--) {
        const p = this.phagosome.particles[i];
        p.age += dt * 0.02;
        if (p.fadingOut) {
          p.alpha -= 0.025 * dt;
          if (p.alpha <= 0) this.phagosome.particles.splice(i, 1);
        }
      }

      // 7. Flagella & intracellular drift
      const swimBoost = 1 + curSpeed * 0.35;
      this.flagella.forEach(f => { f.phase += f.speed * swimBoost * dt; });
      this.cytoplasmicDots.forEach(dot => {
        dot.x = dot.baseX + Math.sin(this.time * dot.speed + dot.phaseX) * dot.drift;
        dot.y = dot.baseY + Math.cos(this.time * dot.speed * 0.85 + dot.phaseY) * dot.drift;
      });
    }

    membraneRadiusOffset(angle) {
      const t = this.time;
      let dr = (
        Math.sin(angle * 3 + t * 2.1) * 1.45 +
        Math.sin(angle * 5 - t * 2.7 + 1.1) * 0.85 +
        Math.sin(angle * 2 + t * 1.2) * 0.95
      ) * S;

      // Soft, rounded pseudopod lips centered at angle = 0 (wider Gaussians avoid pointy pincers)
      for (let i = 0; i < this.bites.length; i++) {
        const p = this.bites[i].progress;
        const diff = normalizeAngle(angle);

        const armEnv = Math.sin(Math.PI * clamp(p / 0.66, 0, 1));
        const armSmooth = armEnv * armEnv;
        const leftArm = Math.exp(-Math.pow((diff - 0.28) / 0.19, 2));
        const rightArm = Math.exp(-Math.pow((diff + 0.28) / 0.19, 2));
        dr += (leftArm + rightArm) * armSmooth * 17.0 * S;

        const cupEnv = Math.sin(Math.PI * clamp(p / 0.80, 0, 1));
        const cupSmooth = cupEnv * cupEnv;
        const cupShape = Math.exp(-Math.pow(diff / 0.24, 2));
        dr -= cupShape * cupSmooth * 20.0 * S;
      }

      return dr;
    }

    draw() {
      ctx.save();
      ctx.translate(this.x, this.y);
      ctx.rotate(this.angle);

      // Flagella
      ctx.strokeStyle = 'rgba(75, 75, 75, 0.34)';
      ctx.lineWidth = Math.max(1.0, 1.35 * S);
      ctx.lineCap = 'round';
      this.flagella.forEach(f => {
        const dr = this.membraneRadiusOffset(f.angle);
        const anchorX = Math.cos(f.angle) * (this.rx + dr - 1.5 * S);
        const anchorY = Math.sin(f.angle) * (this.ry + dr - 1.5 * S);
        const perp = f.angle + Math.PI / 2;

        const pts = [];
        const segments = 10;
        for (let i = 0; i <= segments; i++) {
          const frac = i / segments;
          const dist = frac * f.length;
          const wave = Math.sin(frac * Math.PI * 2.4 - f.phase) * f.amp * Math.pow(frac, 1.5);
          pts.push({
            x: anchorX + Math.cos(f.angle) * dist + Math.cos(perp) * wave,
            y: anchorY + Math.sin(f.angle) * dist + Math.sin(perp) * wave,
          });
        }

        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length - 1; i++) {
          const midX = (pts[i].x + pts[i + 1].x) * 0.5;
          const midY = (pts[i].y + pts[i + 1].y) * 0.5;
          ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
      });

      // Cell membrane
      const membranePoints = [];
      const count = 64;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2;
        const dr = this.membraneRadiusOffset(angle);
        membranePoints.push({
          x: Math.cos(angle) * (this.rx + dr),
          y: Math.sin(angle) * (this.ry + dr),
        });
      }

      traceSmoothClosedPath(membranePoints);
      ctx.fillStyle = 'rgba(105, 105, 105, 0.13)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(65, 65, 65, 0.42)';
      ctx.lineWidth = Math.max(1.4, 2.0 * S);
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Actively engulfed food particles (drawn in local space inside mouth -> midline)
      for (let i = 0; i < this.bites.length; i++) {
        const food = this.bites[i].food;
        drawFoodDot(
          food.localX,
          food.localY,
          food.size * (food.engulfScale || 1),
          food.rgb,
          food.hollow,
          food.fadeOpacity
        );
      }

      // Phagosome vesicle
      const phago = this.phagosome;
      const pRadius = phago.radius * (1 + phago.pulse);
      const pPoints = [];
      const pCount = 24;
      for (let i = 0; i < pCount; i++) {
        const a = (i / pCount) * Math.PI * 2;
        const wobble = (Math.sin(a * 3 - this.time * 1.4) * 0.9 + Math.cos(a * 5 + this.time * 1.1) * 0.5) * S;
        const r = pRadius + wobble;
        pPoints.push({
          x: phago.x + Math.cos(a) * r,
          y: phago.y + Math.sin(a) * r,
        });
      }

      traceSmoothClosedPath(pPoints);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(130, 130, 130, 0.52)';
      ctx.lineWidth = Math.max(1.1, 1.45 * S);
      ctx.stroke();

      // Particles inside phagosome
      phago.particles.forEach(p => {
        const bobX = Math.sin(this.time * 0.8 + p.age * 1.7 + p.x) * 0.8 * S;
        const bobY = Math.cos(this.time * 0.7 + p.age * 1.3 + p.y) * 0.8 * S;
        drawFoodDot(phago.x + p.x + bobX, phago.y + p.y + bobY, p.size, p.rgb, p.hollow, p.alpha);
      });

      // Cytoplasmic granules
      ctx.fillStyle = 'rgba(75, 75, 75, 0.34)';
      this.cytoplasmicDots.forEach(dot => {
        ctx.beginPath();
        ctx.arc(dot.x, dot.y, dot.size, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.restore();
    }
  }

  class BackgroundFoodParticle {
    constructor() {
      this.baseX = Math.random() * width;
      this.baseY = Math.random() * height;
      this.x = this.baseX;
      this.y = this.baseY;
      this.size = 2.4 + Math.random() * 2.8;
      this.rgb = foodPalette[Math.floor(Math.random() * foodPalette.length)];
      this.hollow = Math.random() < 0.5;
      this.targetOpacity = 0.14 + Math.random() * 0.24;
      this.fadeOpacity = 0;
      this.driftPhaseX = Math.random() * Math.PI * 2;
      this.driftPhaseY = Math.random() * Math.PI * 2;
      this.driftSpeedX = 0.18 + Math.random() * 0.18;
      this.driftSpeedY = 0.15 + Math.random() * 0.16;
      this.driftAmp = 2.2 + Math.random() * 2.8;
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
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else {
        ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${this.fadeOpacity})`;
        ctx.fill();
      }
    }
  }

  class FoodParticle {
    constructor() {
      this.baseX = Math.random() * width;
      this.baseY = Math.random() * height;
      this.x = this.baseX;
      this.y = this.baseY;
      this.size = 2.3 + Math.random() * 2.1;
      this.rgb = foodPalette[Math.floor(Math.random() * foodPalette.length)];
      this.hollow = Math.random() < 0.5;
      this.eaten = false;
      this.engulfing = false;
      this.engulfProgress = 0;
      this.engulfScale = 1;
      this.localX = 0;
      this.localY = 0;
      this.fadeOpacity = 0;
      this.driftPhaseX = Math.random() * Math.PI * 2;
      this.driftPhaseY = Math.random() * Math.PI * 2;
      this.driftSpeedX = 0.25 + Math.random() * 0.25;
      this.driftSpeedY = 0.2 + Math.random() * 0.22;
      this.driftAmp = 2.8 + Math.random() * 3.5;
    }

    update(timeSec, deltaTime) {
      if (this.fadeOpacity < 1.0) {
        this.fadeOpacity = Math.min(this.fadeOpacity + 0.02 * deltaTime, 1.0);
      }
      if (!this.engulfing && !this.eaten && !reducedMotion) {
        this.x = this.baseX + Math.sin(timeSec * this.driftSpeedX + this.driftPhaseX) * this.driftAmp;
        this.y = this.baseY + Math.cos(timeSec * this.driftSpeedY + this.driftPhaseY) * this.driftAmp;
      }
      if (this.baseX > width + 10) this.baseX = Math.random() * width;
      if (this.baseY > height + 10) this.baseY = Math.random() * height;
    }

    draw() {
      if (this.eaten || this.engulfing) return;
      drawFoodDot(this.x, this.y, this.size, this.rgb, this.hollow, this.fadeOpacity);
    }
  }

  function spawnFoodAwayFrom(obstacles, microbeRef) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const candidate = new FoodParticle();
      if (!isInsideObstacle(candidate.x, candidate.y, obstacles, 30) &&
          Math.hypot(candidate.x - microbeRef.x, candidate.y - microbeRef.y) > 120) {
        return candidate;
      }
    }
    return null;
  }

  const microbe = new Microbe();
  const backgroundFoodParticles = Array.from(
    { length: config.backgroundFoodCount },
    () => new BackgroundFoodParticle()
  );

  const initialObstacles = getObstacles(true);
  const foodParticles = [];
  for (let i = 0; i < config.foodParticleCount; i++) {
    const candidate = spawnFoodAwayFrom(initialObstacles, microbe);
    if (candidate) foodParticles.push(candidate);
  }

  let rafId = null;
  let lastTime = performance.now();

  function animate(currentTime) {
    const deltaTime = clamp((currentTime - lastTime) / 16.6667, 0.05, 2.0);
    lastTime = currentTime;

    ctx.clearRect(0, 0, width, height);
    const currentObstacles = getObstacles(false, currentTime);

    for (let i = 0; i < foodParticles.length; i++) {
      const food = foodParticles[i];
      if (food.eaten) {
        const replacement = spawnFoodAwayFrom(currentObstacles, microbe);
        if (replacement) foodParticles[i] = replacement;
        continue;
      }
      if (!food.engulfing && isInsideObstacle(food.x, food.y, currentObstacles, 28)) {
        const replacement = spawnFoodAwayFrom(currentObstacles, microbe);
        if (replacement) {
          if (microbe.currentTarget === food) microbe.currentTarget = null;
          foodParticles[i] = replacement;
        }
      }
    }

    const timeSec = currentTime * 0.001;
    backgroundFoodParticles.forEach(bg => {
      bg.update(timeSec, deltaTime);
      bg.draw();
    });

    foodParticles.forEach(food => {
      food.update(timeSec, deltaTime);
      food.draw();
    });

    microbe.update(foodParticles, currentObstacles, currentTime, deltaTime);
    microbe.draw();

    rafId = requestAnimationFrame(animate);
  }

  rafId = requestAnimationFrame(animate);

  const cleanup = () => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    window.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('mouseleave', onPointerLeave);
    window.removeEventListener('resize', resizeCanvas);
    window.removeEventListener('scroll', markObstaclesDirty);
  };
  canvas._microbeCleanup = cleanup;

  return {
    destroy: cleanup,
    refreshObstacles: markObstaclesDirty,
  };
}

function autoInitMicrobeIfConfigured() {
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
  window._microbeController = initMicrobeAnimation(config);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', autoInitMicrobeIfConfigured);
} else {
  autoInitMicrobeIfConfigured();
}

window.initMicrobeAnimation = initMicrobeAnimation;
