(() => {
  'use strict';

  const DT = 1 / 120;
  const SUBSTEPS = 4;
  const GRAVITY = 1000;
  const MAX_SPEED = 5200;
  const LAUNCH_ANGLE = -50 * Math.PI / 180;
  const cache = new WeakMap();

  function clamp(x, lo, hi) {
    return Math.max(lo, Math.min(hi, x));
  }

  function random(world) {
    world.rngState = (Math.imul(world.rngState, 1664525) + 1013904223) >>> 0;
    return world.rngState / 4294967296;
  }

  function prepare(geometry) {
    if (cache.has(geometry)) return cache.get(geometry);

    const colliders = geometry.colliders.map(s => {
      const dx = s.b.x - s.a.x;
      const dy = s.b.y - s.a.y;
      const reach = geometry.ballStart.radius + s.radius;
      return {
        ...s,
        dx, dy,
        invLengthSq: 1 / (dx * dx + dy * dy || 1),
        minX: Math.min(s.a.x, s.b.x) - reach,
        maxX: Math.max(s.a.x, s.b.x) + reach,
        minY: Math.min(s.a.y, s.b.y) - reach,
        maxY: Math.max(s.a.y, s.b.y) + reach,
        reach
      };
    });

    const data = { colliders, powers: null };
    cache.set(geometry, data);
    return data;
  }

  function createWorld(geometry) {
    return {
      geometry,
      colliders: prepare(geometry).colliders,
      ball: {
        ...geometry.ballStart,
        vx: 0,
        vy: 0,
        omega: 0
      },
      active: false,
      impacts: [],
      flightTime: 0,
      hopUntil: 0,
      rngState: 0,
      gateOn: false,
      restTime: 0,
      capTime: 0,
      capId: null,
      slot: 0,
      accumulator: 0,
      silent: false
    };
  }

  function launch(world, power = 0, spin = 0, angleJit = 0, speedJit = 1, seed = 1) {
    const b = world.ball;
    const speed = (1120 + clamp(power, 0, 1) * 300) * speedJit;
    const angle = LAUNCH_ANGLE + angleJit;

    Object.assign(b, world.geometry.ballStart);
    b.vx = Math.cos(angle) * speed;
    b.vy = Math.sin(angle) * speed;
    b.omega = b.vx / b.radius + spin;

    world.active = true;
    world.slot = 0;
    world.restTime = 0;
    world.flightTime = 0;
    world.rngState = seed >>> 0;
    world.hopUntil = 11 + random(world) * 1.5;
    world.gateOn = false;
    world.capTime = 0;
    world.capId = null;
    world.accumulator = 0;
    world.impacts.length = 0;
  }

  function impact(world, speed, kind) {
    if (!world.silent && speed > 20) {
      world.impacts.push({ speed, kind });
    }
  }

  function hop(world) {
    const b = world.ball;
    const tray = world.geometry.tray;
    const t = clamp((world.flightTime - 2) / (world.hopUntil - 2), 0, 1);
    const height = (110 + 410 * (1 - t) ** 2) * (0.8 + random(world) * 0.4);
    const depth = Math.max(0, b.y + b.radius - tray.dividerTop);
    const upward = Math.sqrt(2 * GRAVITY * (depth + height));

    b.vy = Math.min(b.vy, -upward);
    const direction = random(world) < 0.5 ? -1 : 1;
    b.vx += direction * (60 + random(world) * 120);
  }

  function collide(world, s, h) {
    const b = world.ball;
    if (b.x < s.minX || b.x > s.maxX ||
        b.y < s.minY || b.y > s.maxY) return null;

    const ax = b.x - s.a.x;
    const ay = b.y - s.a.y;
    const u = clamp((ax * s.dx + ay * s.dy) * s.invLengthSq, 0, 1);
    const dx = ax - s.dx * u;
    const dy = ay - s.dy * u;
    const distSq = dx * dx + dy * dy;

    if (distSq >= s.reach * s.reach) return null;

    const dist = Math.sqrt(distSq);
    let nx, ny;

    if (dist > 1e-8) {
      nx = dx / dist;
      ny = dy / dist;
    } else {
      const speed = Math.hypot(b.vx, b.vy);
      nx = speed ? -b.vx / speed : 0;
      ny = speed ? -b.vy / speed : -1;
    }

    const penetration = s.reach - dist;
    b.x += nx * penetration;
    b.y += ny * penetration;

    const vn = b.vx * nx + b.vy * ny;
    if (vn < 0) {
      const incoming = -vn;
      const bottom = s.kind === 'slot-bottom' || s.kind === 'floor';
      const restitution = incoming < 35 ? 0 : bottom ? (incoming > 220 ? 0.55 : 0.15) : s.kind === 'divider' ? 0.62 : 0.95;
      const impulse = incoming * (1 + restitution);

      b.vx += nx * impulse;
      b.vy += ny * impulse;
      impact(world, incoming, s.kind);

      // Clockwise-positive rotation in screen coordinates.
      const tx = -ny;
      const ty = nx;
      const vt = b.vx * tx + b.vy * ty;
      const slip = vt - b.omega * b.radius;
      const friction = clamp(-slip * 0.28, -impulse * 0.13, impulse * 0.13);

      b.vx += tx * friction;
      b.vy += ty * friction;

      let rolling = vt + friction;
      if (bottom && ny < -0.8 && incoming < 35) {
        const drag = Math.min(Math.abs(rolling), 520 * h);
        const change = -Math.sign(rolling) * drag;
        b.vx += tx * change;
        b.vy += ty * change;
        rolling += change;
      }

      b.omega = rolling / b.radius;

      // Boost only incoming contacts on upward-facing cup surfaces.
      if (world.flightTime < world.hopUntil && ny < -1e-8 &&
          (bottom || s.kind === 'divider')) {
        hop(world);
      }
    }

    return s.kind === 'divider' && u === 0 && ny < -0.2 ? s : null;
  }

  function substep(world, h) {
    const b = world.ball;
    const g = world.geometry;
    const tray = g.tray;

    b.vy += GRAVITY * h;
    const speedSq = b.vx * b.vx + b.vy * b.vy;
    if (speedSq > MAX_SPEED * MAX_SPEED) {
      const scale = MAX_SPEED / Math.sqrt(speedSq);
      b.vx *= scale;
      b.vy *= scale;
    }

    b.x += b.vx * h;
    b.y += b.vy * h;
    b.angle += b.omega * h;

    world.flightTime = (world.flightTime || 0) + h;
    if (b.x > g.tray.left + b.radius + 30) world.gateOn = true;

    let cap = null;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < world.colliders.length; i++) {
        const c = world.colliders[i];
        if (c.kind === 'gate' && !world.gateOn) continue;
        const contact = collide(world, c, h);
        if (contact) cap = contact;
      }
    }

    if (world.flightTime < world.hopUntil) {
      // Preserve the direction produced by wall and rim collisions.
      b.vx = (b.vx < 0 ? -1 : 1) * clamp(Math.abs(b.vx), 120, 900);
      world.restTime = 0;
      world.capTime = 0;
      world.capId = null;
      return;
    }

    const speed = Math.hypot(b.vx, b.vy);

    if (cap && speed < 30 && b.y < tray.dividerTop + b.radius) {
      if (world.capId !== cap.id) world.capTime = 0;
      world.capId = cap.id;
      world.capTime += h;

      if (world.capTime > 0.6) {
        b.vx = b.x < cap.a.x ? -120 : 120;
        world.capTime = 0;
      }
    } else {
      world.capTime = 0;
      world.capId = null;
    }

    if (speed < 25 && b.y > tray.dividerTop && !cap) {
      world.restTime += h;
      if (world.restTime >= 0.5 - 1e-9) {
        const index = Math.floor((b.x - tray.left) / tray.pitch);
        const slot = g.slots[clamp(index, 0, g.slots.length - 1)];
        world.slot = slot.id;
        world.active = false;
        b.vx = b.vy = b.omega = 0;
      }
    } else {
      world.restTime = 0;
    }
  }

  function step(world, dt = DT) {
    world.impacts.length = 0;
    if (!world.active || !Number.isFinite(dt) || dt <= 0) return;

    world.accumulator += dt;
    while (world.active && world.accumulator + 1e-10 >= DT) {
      world.accumulator -= DT;
      for (let i = 0; i < SUBSTEPS && world.active; i++) {
        substep(world, DT / SUBSTEPS);
      }
    }
  }

  function settledSlot(world) {
    return world.flightTime < world.hopUntil ? 0 : world.slot;
  }

  function findPowerForSlot(geometry, slotId) {
    if (!Number.isInteger(slotId) ||
        slotId < 1 || slotId > geometry.slots.length) return null;

    const data = prepare(geometry);
    if (!data.powers) {
      data.powers = new Array(geometry.slots.length + 1).fill(null);
      data.searchIndex = 0;
    }

    if (data.powers[slotId]) return data.powers[slotId];

    const w = createWorld(geometry);
    w.silent = true;

    // Replay deterministic power/seed pairs with the live physics.
    // Cache other successful landings so later requests can reuse them.
    while (data.searchIndex < 512 && !data.powers[slotId]) {
      const i = ++data.searchIndex;
      const seed = Math.imul(i, 0x9e3779b1) >>> 0;
      const power = ((i * 137) % 501) / 500;
      launch(w, power, 0, 0, 1, seed);

      for (let frame = 0; frame < 3600 && w.active; frame++) {
        step(w, DT);
      }

      const result = settledSlot(w);
      if (result && !data.powers[result]) {
        data.powers[result] = { power, seed };
      }
    }
    return data.powers[slotId];
  }

  window.FortunePhysics = {
    createWorld, step, launch, settledSlot, findPowerForSlot
  };
})();