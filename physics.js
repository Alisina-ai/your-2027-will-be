(() => {
  'use strict';

  const DT = 1 / 120;
  const SUBSTEPS = 4;
  const GRAVITY = 3000;
  const MAX_SPEED = 5200;
  const LAUNCH_ANGLE = -24 * Math.PI / 180;
  const cache = new WeakMap();

  function clamp(x, lo, hi) {
    return Math.max(lo, Math.min(hi, x));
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
      restTime: 0,
      capTime: 0,
      capId: null,
      slot: 0,
      accumulator: 0,
      silent: false
    };
  }

  function launch(world, power = 0, spin = 0, angleJit = 0, speedJit = 1) {
    const b = world.ball;
    const speed = (2350 + clamp(power, 0, 1) * 1100) * speedJit;
    const angle = LAUNCH_ANGLE + angleJit;

    Object.assign(b, world.geometry.ballStart);
    b.vx = Math.cos(angle) * speed;
    b.vy = Math.sin(angle) * speed;
    b.omega = b.vx / b.radius + spin;

    world.active = true;
    world.slot = 0;
    world.restTime = 0;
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
      const restitution = incoming < 35 ? 0 : bottom ? (incoming > 260 ? 0.5 : 0.2) : s.kind === 'divider' ? 0.64 : 0.5;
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

    // Keep rebounds out of the open gutter beneath the launch ledge.
    if (b.y > g.ledge.y + g.ledge.height + b.radius &&
        b.x < tray.left + b.radius) {
      b.x = tray.left + b.radius;
      if (b.vx < 0) {
        impact(world, -b.vx, 'wall');
        b.vx *= -0.55;
      }
    }

    let cap = null;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < world.colliders.length; i++) {
        const contact = collide(world, world.colliders[i], h);
        if (contact) cap = contact;
      }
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
    return world.slot;
  }

  function findPowerForSlot(geometry, slotId) {
    if (!Number.isInteger(slotId) ||
        slotId < 1 || slotId > geometry.slots.length) return null;

    const data = prepare(geometry);
    if (!data.powers) {
      const w = createWorld(geometry);
      w.silent = true;
      const best = new Array(geometry.slots.length + 1).fill(null);
      const lengths = new Array(best.length).fill(0);
      let previous = 0;
      let start = 0;

      for (let i = 0; i <= 501; i++) {
        let result = 0;
        if (i <= 500) {
          launch(w, i / 500, 0);
          for (let frame = 0; frame < 1200 && w.active; frame++) {
            step(w, DT);
          }
          result = settledSlot(w);
        }

        if (result !== previous) {
          const length = i - start;
          if (previous && length > lengths[previous]) {
            lengths[previous] = length;
            best[previous] = Math.floor((start + i - 1) / 2) / 500;
          }
          previous = result;
          start = i;
        }
      }
      data.powers = best;
    }
    return data.powers[slotId];
  }

  window.FortunePhysics = {
    createWorld, step, launch, settledSlot, findPowerForSlot
  };
})();