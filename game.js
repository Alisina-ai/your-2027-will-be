(() => {
  'use strict';

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d', { alpha: false });

  // === GEOMETRY ===
  // All rendering and future physics use logical 1080 × 1920 coordinates.
  // Origin: top left. Positive X: right. Positive Y: down.

  const W = 1080;
  const H = 1920;
  const BALL_RADIUS = 45;

  const ledge = {
    x: 0, y: 1114, width: 112, height: 46, corner: 5
  };

  const tray = {
    left: ledge.width,
    right: 1022,
    top: 1634,
    bottom: H,
    wallTop: 620,
    dividerTop: 1634,
    dividerRadius: 9,
    cupBottom: 1788,
    cupRadius: 42,
    iconSize: 116,
    iconCenterY: 1719,
    slotCount: 7
  };

  tray.pitch = (tray.right - tray.left) / tray.slotCount;
  tray.iconTop = tray.iconCenterY - tray.iconSize / 2;

  const ballStart = {
    x: 65,
    y: ledge.y - BALL_RADIUS,
    radius: BALL_RADIUS,
    angle: 0
  };

  // The club is drawn in local coordinates about its upper grip.
  const club = {
    pivot: { x: 198, y: 665 },
    length: 371,
    restAngle: 0.466,
    headWidth: 65,
    headHeight: 35
  };

  const fortunes = [
    { file: 'ring.png',     label: 'Love',     emoji: '💍' },
    { file: 'money.png',    label: 'Rich',     emoji: '💸' },
    { file: 'hospital.png', label: 'Hospital', emoji: '🏥' },
    { file: 'injured.png',  label: 'Injured',  emoji: '🤕' },
    { file: 'baby.png',     label: 'Baby',     emoji: '🍼' },
    { file: 'wedding.png',  label: 'Wedding',  emoji: '💒' },
    { file: 'coffin.png',   label: 'RIP',      emoji: '💀' }
  ];

  const slots = fortunes.map((fortune, index) => {
    const x0 = tray.left + index * tray.pitch;
    const x1 = x0 + tray.pitch;
    const left = x0 + (index === 0 ? 0 : tray.dividerRadius);
    const right = x1 - (index === fortunes.length - 1 ? 0 : tray.dividerRadius);

    return {
      id: index + 1,
      ...fortune,
      src: `/icons/${fortune.file}`,
      x0, x1,
      left, right,
      centerX: (x0 + x1) / 2,
      width: right - left,
      bottom: tray.cupBottom,
      iconY: tray.iconCenterY,
      supportY: tray.iconCenterY + 16,
      restingBallY: tray.iconCenterY + 16 - BALL_RADIUS
    };
  });

  // A segment is a capsule with radius zero. For circle collision,
  // compare the closest point distance against ball.radius + radius.
  function segment(id, kind, x1, y1, x2, y2, radius = 0, extra = {}) {
    return {
      id, kind,
      shape: radius > 0 ? 'capsule' : 'segment',
      a: { x: x1, y: y1 },
      b: { x: x2, y: y2 },
      radius,
      ...extra
    };
  }

  const walls = [
    segment('left-boundary', 'wall', 0, -H, 0, H, 0, { invisible: true }),
    segment('right-boundary', 'wall', tray.right, -H, tray.right, tray.wallTop, 0, {
      invisible: true
    }),
    segment('right-wall', 'wall', tray.right, tray.wallTop, tray.right, H),
    segment('left-pillar', 'wall', ledge.width, ledge.y + ledge.height, ledge.width, tray.top),
    segment('tray-left', 'wall', tray.left, tray.top, tray.left, H)
  ];

  const ledgeSegments = [
    segment('ledge-top', 'ledge', 0, ledge.y, ledge.width, ledge.y),
    segment('ledge-edge', 'ledge', ledge.width, ledge.y,
      ledge.width, ledge.y + ledge.height),
    segment('ledge-bottom', 'ledge', 0, ledge.y + ledge.height,
      ledge.width, ledge.y + ledge.height)
  ];

  const dividers = Array.from({ length: tray.slotCount - 1 }, (_, i) => {
    const x = tray.left + (i + 1) * tray.pitch;
    return segment(
      `divider-${i + 1}`, 'divider',
      x, tray.dividerTop + tray.dividerRadius,
      x, tray.cupBottom - tray.cupRadius,
      tray.dividerRadius
    );
  });

  // Each icon acts as a physical support so the ball settles on top
  // of the artwork rather than overlapping it at the wooden cup bottom.
  const slotBottoms = slots.map(slot =>
    segment(`slot-${slot.id}-support`, 'slot-bottom',
      slot.left, slot.supportY, slot.right, slot.supportY,
      0, { slotId: slot.id })
  );

  // The floor is behind the cups, never across their open mouths.
  const floor = [
    segment('floor-base', 'floor', tray.left, tray.cupBottom,
      tray.right, tray.cupBottom)
  ];

  const geometry = {
    width: W,
    height: H,
    ballStart,
    club,
    ledge,
    tray,
    slots,
    walls,
    ledgeSegments,
    dividers,
    slotBottoms,
    floor,
    colliders: [
      ...walls, ...ledgeSegments, ...dividers, ...slotBottoms, ...floor
    ]
  };

  // Public geometry for the later physics and input phases.
  window.FortuneScene = { geometry };

  // === RENDER ===

  const images = new Map();
  const TAU = Math.PI * 2;
  const FONT = 'Arial, Helvetica, sans-serif';
  const EMOJI = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';

  function preloadImages() {
    return Promise.all(slots.map(slot => new Promise(resolve => {
      const image = new Image();
      image.decoding = 'async';

      image.onload = () => {
        images.set(slot.id, image);
        resolve();
      };

      // Keep the scene usable if an individual asset is unavailable.
      image.onerror = () => resolve();
      image.src = slot.src;
    })));
  }

  function seededRandom(seed) {
    return () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }

  function roundedRect(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  // Create a reusable grain texture once, using deterministic noise.
  // The texture runs horizontally; rotate it for upright wood pieces.
  function makeWood() {
    const wood = document.createElement('canvas');
    wood.width = 1080;
    wood.height = 480;
    const c = wood.getContext('2d');
    const random = seededRandom(2027);

    c.fillStyle = '#E9A94F';
    c.fillRect(0, 0, wood.width, wood.height);

    for (let y = 0; y < wood.height + 10; y += 3 + random() * 8) {
      const phase = random() * TAU;
      const frequency = 0.009 + random() * 0.019;
      const amplitude = 1.5 + random() * 4;
      const offset = random() * 300;

      c.beginPath();
      for (let x = -5; x <= wood.width + 5; x += 5) {
        const wave = Math.sin(x * frequency + phase) * amplitude
          + Math.sin(x * 0.037 + phase * 2) * 1.3
          + Math.sin((x + offset) * 0.005) * 4;
        c.lineTo(x, y + wave);
      }

      c.strokeStyle = random() < 0.8 ? '#C9833A' : '#FFCF78';
      c.globalAlpha = 0.20 + random() * 0.34;
      c.lineWidth = 0.7 + random() * 1.9;
      c.stroke();
    }

    for (let i = 0; i < 17; i++) {
      const x = random() * wood.width;
      const y = random() * wood.height;
      const size = 8 + random() * 18;

      for (let j = 1; j <= 3; j++) {
        c.beginPath();
        c.ellipse(x, y, size * j * 0.65, j * 2.1, 0.04, 0, TAU);
        c.strokeStyle = '#C9833A';
        c.globalAlpha = 0.27;
        c.lineWidth = 1.1;
        c.stroke();
      }
    }

    c.globalAlpha = 1;
    const pixels = c.getImageData(0, 0, wood.width, wood.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const noise = (random() - 0.5) * 12;
      pixels.data[i] += noise;
      pixels.data[i + 1] += noise;
      pixels.data[i + 2] += noise;
    }
    c.putImageData(pixels, 0, 0);
    return wood;
  }

  const woodTexture = makeWood();
  const woodPattern = ctx.createPattern(woodTexture, 'repeat');

  function fillWood(x, y, w, h, radius = 0, vertical = false) {
    ctx.save();
    roundedRect(ctx, x, y, w, h, radius);
    ctx.clip();
    ctx.translate(x, y);

    if (vertical) {
      ctx.translate(w, 0);
      ctx.rotate(Math.PI / 2);
    }

    ctx.fillStyle = woodPattern;
    ctx.fillRect(0, 0, vertical ? h : w, vertical ? w : h);
    ctx.restore();
  }

  function drawTitle() {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFF';
    ctx.font = `500 56px ${FONT}`;
    ctx.fillText('Your 2027 will be...', W / 2, 165);
    ctx.font = `56px ${EMOJI}`;
    ctx.fillText('😱😱', W / 2, 245);
    ctx.restore();
  }

  function drawLedge() {
    const { x, y, width, height, corner } = ledge;
    fillWood(x - corner, y, width + corner, height, corner);

    ctx.fillStyle = 'rgba(255,224,156,0.55)';
    ctx.fillRect(x, y, width - corner, 2.5);

    ctx.fillStyle = 'rgba(129,66,19,0.25)';
    ctx.fillRect(x, y + height - 4, width - corner, 4);
  }

  function drawCup(slot) {
    const { left, right, bottom } = slot;
    const radius = Math.min(tray.cupRadius, slot.width / 2);
    const top = tray.top - 1;

    ctx.beginPath();
    ctx.moveTo(left, top);
    ctx.lineTo(right, top);
    ctx.lineTo(right, bottom - radius);
    ctx.quadraticCurveTo(right, bottom, right - radius, bottom);
    ctx.lineTo(left + radius, bottom);
    ctx.quadraticCurveTo(left, bottom, left, bottom - radius);
    ctx.closePath();
    ctx.fillStyle = '#000';
    ctx.fill();
  }

  function drawIcon(slot) {
    const image = images.get(slot.id);
    const size = tray.iconSize;

    if (image && image.naturalWidth && image.naturalHeight) {
      const scale = Math.min(size / image.naturalWidth, size / image.naturalHeight);
      const w = image.naturalWidth * scale;
      const h = image.naturalHeight * scale;
      ctx.drawImage(image, slot.centerX - w / 2, slot.iconY - h / 2, w, h);
    } else {
      ctx.save();
      ctx.font = `92px ${EMOJI}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#FFF';
      ctx.fillText(slot.emoji, slot.centerX, slot.iconY, size);
      ctx.restore();
    }
  }

  function drawTray() {
    fillWood(tray.left, tray.top, W - tray.left, H - tray.top);

    fillWood(tray.right, tray.wallTop, W - tray.right + 5,
      tray.top - tray.wallTop + 5, 5, true);
    // left side wall above the ledge
    fillWood(0, tray.wallTop, 30, ledge.y - tray.wallTop + 4, 5, true);
    // left pillar under the ledge (like the original's side wall)
    fillWood(0, ledge.y + ledge.height - 4, ledge.width, tray.top - ledge.y - ledge.height + 8);

    ctx.fillStyle = 'rgba(255,225,157,0.52)';
    ctx.fillRect(tray.right + 4, tray.wallTop, W - tray.right - 4, 3);
    ctx.fillRect(tray.right, tray.wallTop + 5, 2.5, tray.top - tray.wallTop);

    for (const slot of slots) drawCup(slot);

    for (const divider of dividers) {
      const r = divider.radius;
      const x = divider.a.x - r;
      const y = divider.a.y - r;
      const height = divider.b.y - y + r;

      fillWood(x, y, r * 2, height, r, true);

      ctx.fillStyle = 'rgba(255,224,151,0.50)';
      ctx.fillRect(x + 1, y + r, 1.8, height - r * 2);
      ctx.fillStyle = 'rgba(141,73,20,0.25)';
      ctx.fillRect(x + r * 2 - 2, y + r, 2, height - r * 2);
    }

    for (const slot of slots) drawIcon(slot);
  }

  function drawClub(angle = club.restAngle) {
    ctx.save();
    ctx.translate(club.pivot.x, club.pivot.y);
    ctx.rotate(angle);

    const shaft = ctx.createLinearGradient(-5, 0, 5, 0);
    shaft.addColorStop(0, '#82888E');
    shaft.addColorStop(0.37, '#F1F4F7');
    shaft.addColorStop(1, '#A4ABB1');

    roundedRect(ctx, -4, 0, 8, club.length, 4);
    ctx.fillStyle = shaft;
    ctx.fill();

    roundedRect(ctx, -7, -12, 14, 84, 6);
    ctx.fillStyle = '#474B51';
    ctx.fill();

    ctx.fillStyle = '#B8BEC5';
    ctx.fillRect(-6, 66, 12, 5);

    ctx.translate(0, club.length);
    ctx.rotate(-0.25);

    const metal = ctx.createLinearGradient(0, -17, 0, 18);
    metal.addColorStop(0, '#FFFFFF');
    metal.addColorStop(0.45, '#E7EBEF');
    metal.addColorStop(1, '#929DA8');

    ctx.beginPath();
    ctx.moveTo(-7, -17);
    ctx.lineTo(6, -17);
    ctx.quadraticCurveTo(7, -8, 17, -7);
    ctx.lineTo(40, -5);
    ctx.quadraticCurveTo(47, -4, 46, 4);
    ctx.lineTo(44, 14);
    ctx.quadraticCurveTo(43, 19, 35, 18);
    ctx.lineTo(-11, 16);
    ctx.quadraticCurveTo(-21, 15, -18, 5);
    ctx.closePath();
    ctx.fillStyle = metal;
    ctx.fill();

    ctx.strokeStyle = 'rgba(80,91,103,0.58)';
    ctx.lineWidth = 1.4;
    for (let y = 0; y <= 10; y += 4) {
      ctx.beginPath();
      ctx.moveTo(3, y);
      ctx.lineTo(36, y + 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawFirework(x, y, radius) {
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = '#FFE485';
    ctx.lineWidth = 1.3;
    ctx.lineCap = 'round';

    for (let i = 0; i < 10; i++) {
      const a = i * TAU / 10;
      const length = radius * (i % 2 ? 0.7 : 1);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 2.5, Math.sin(a) * 2.5);
      ctx.lineTo(Math.cos(a) * length, Math.sin(a) * length);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawBall(ball) {
    const { x, y, radius: r, angle } = ball;
    ctx.save();
    ctx.translate(x, y);

    const sphere = ctx.createRadialGradient(-17, -21, 1, -7, -9, r * 1.18);
    sphere.addColorStop(0, '#FF9186');
    sphere.addColorStop(0.23, '#FF403C');
    sphere.addColorStop(0.54, '#EA101D');
    sphere.addColorStop(0.82, '#B60413');
    sphere.addColorStop(1, '#66000A');

    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fillStyle = sphere;
    ctx.fill();
    ctx.clip();

    // Printed artwork rotates independently of the fixed light source.
    ctx.save();
    ctx.rotate(angle);

    drawFirework(1, -25, 9);
    drawFirework(-19, 22, 6);
    drawFirework(19, 21, 8);

    ctx.fillStyle = '#FFE891';
    for (const [sx, sy] of [[-27,-16], [24,-18], [0,28], [-31,13], [30,12]]) {
      ctx.beginPath();
      ctx.arc(sx, sy, 1.5, 0, TAU);
      ctx.fill();
    }

    const gold = ctx.createLinearGradient(0, -13, 0, 13);
    gold.addColorStop(0, '#FFF3A5');
    gold.addColorStop(0.5, '#FFDC57');
    gold.addColorStop(1, '#E59A27');

    ctx.font = `900 29px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#9A290C';
    ctx.strokeText('2027', 0, 2, 76);
    ctx.fillStyle = gold;
    ctx.fillText('2027', 0, 2, 76);
    ctx.restore();

    ctx.beginPath();
    ctx.ellipse(-17, -27, 13, 5, -0.53, 0, TAU);
    ctx.fillStyle = 'rgba(255,255,255,0.29)';
    ctx.fill();
    ctx.restore();
  }

  const physics = window.FortunePhysics;
  const world = physics.createWorld(geometry);
  const params = new URLSearchParams(location.search);
  const target = Number(params.get('land'));
  const recording = params.get('rec') === '1';
  const fixedDt = 1 / 120;
  const contactAngle = 0.40;

  const state = {
    mode: 'idle',
    power: 0,
    clubAngle: club.restAngle,
    slot: 0,
    world
  };

  const overlays = [];
  let forcedPower = null;
  let pointerId = null;
  let chargeStart = 0;
  let swingTime = 0;
  let accumulator = 0;
  let lastTime = 0;
  let autoTimer = 0;

  function emit(type, detail = {}) {
    window.dispatchEvent(new CustomEvent(`fortune:${type}`, { detail }));
  }

  function reset() {
    clearTimeout(autoTimer);
    pointerId = null;
    Object.assign(world, physics.createWorld(geometry));
    state.mode = 'idle';
    state.power = 0;
    state.clubAngle = club.restAngle;
    state.slot = 0;
    swingTime = 0;
    accumulator = 0;
  }

  function autoSwing(power = Math.random()) {
    if (state.mode !== 'idle' && state.mode !== 'charging') return false;
    clearTimeout(autoTimer);
    pointerId = null;
    state.power = forcedPower ?? Math.max(0, Math.min(1, power));
    state.mode = 'swinging';
    swingTime = 0;
    accumulator = 0;
    return true;
  }

  function chargePower(now) {
    const phase = ((now - chargeStart) / 1400) % 1;
    return 1 - Math.abs(phase * 2 - 1);
  }

  window.addEventListener('pointerdown', e => {
    if (state.mode !== 'idle' || !e.isPrimary || e.button !== 0) return;
    if (e.target.closest?.('button,a,input,[data-game-ui]')) return;

    clearTimeout(autoTimer);
    pointerId = e.pointerId;
    chargeStart = performance.now();
    state.mode = 'charging';
    state.power = 0;

    try { canvas.setPointerCapture(pointerId); } catch (_) {}
    e.preventDefault();
  }, { passive: false });

  window.addEventListener('pointerup', e => {
    if (e.pointerId !== pointerId || state.mode !== 'charging') return;
    autoSwing(chargePower(performance.now()));
  });

  window.addEventListener('pointercancel', e => {
    if (e.pointerId === pointerId && state.mode === 'charging') reset();
  });

  window.addEventListener('blur', () => {
    if (state.mode === 'charging') reset();
    lastTime = 0;
  });

  document.addEventListener('visibilitychange', () => {
    lastTime = 0;
    if (document.hidden && state.mode === 'charging') reset();
  });

  function drawMeter() {
    const x = 24, y = 904, w = 296, h = 28;
    ctx.save();

    roundedRect(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = 'rgba(0,0,0,0.85)';
    ctx.fill();
    ctx.strokeStyle = '#FFF';
    ctx.lineWidth = 3;
    ctx.stroke();

    const gradient = ctx.createLinearGradient(x, 0, x + w, 0);
    gradient.addColorStop(0, '#2EE6A6');
    gradient.addColorStop(0.52, '#F5E663');
    gradient.addColorStop(1, '#FF403C');

    roundedRect(ctx, x + 5, y + 5, w - 10, h - 10, 9);
    ctx.clip();
    ctx.fillStyle = gradient;
    ctx.fillRect(x + 5, y + 5, (w - 10) * state.power, h - 10);
    ctx.restore();
  }

  function render(t = performance.now()) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    drawTitle();
    drawLedge();
    drawTray();
    drawClub(state.clubAngle);
    drawBall(world.ball);

    if (state.mode === 'charging' && !recording) drawMeter();

    for (const overlay of overlays) {
      ctx.save();
      try { overlay(ctx, t); }
      finally { ctx.restore(); }
    }
  }

  function update(dt, now) {
    if (state.mode === 'charging') {
      state.power = chargePower(now);
      return;
    }

    if (state.mode === 'swinging') {
      swingTime += dt;
      const backAngle = club.restAngle + 0.35;

      if (swingTime < 0.12) {
        const u = swingTime / 0.12;
        state.clubAngle = club.restAngle + 0.35 * Math.sin(u * Math.PI / 2);
        return;
      }

      if (swingTime < 0.21) {
        const u = (swingTime - 0.12) / 0.09;
        state.clubAngle = backAngle + (contactAngle - backAngle) * u * u;
        return;
      }

      state.clubAngle = contactAngle;
      state.mode = 'flying';
      const luck = forcedPower === null;
      const spin = luck ? (Math.random() - 0.5) * 6 : 0;
      // Each player's luck: small random change of angle and speed,
      // so the same swing power can end in a different slot.
      const angleJit = luck ? (Math.random() - 0.5) * 0.16 : 0;
      const speedJit = luck ? 1 + (Math.random() - 0.5) * 0.18 : 1;
      physics.launch(world, state.power, spin, angleJit, speedJit);
      emit('swing', { power: state.power });
      dt = swingTime - 0.21;
      swingTime = 0.21;
    }

    if (state.mode !== 'flying') return;

    swingTime += dt;
    const follow = Math.min(1, (swingTime - 0.21) / 0.22);
    state.clubAngle = contactAngle - 1.05 * (1 - (1 - follow) ** 3);

    accumulator += dt;
    while (accumulator + 1e-10 >= fixedDt && state.mode === 'flying') {
      accumulator -= fixedDt;
      physics.step(world, fixedDt);

      for (const hit of world.impacts) emit('impact', hit);

      const slot = physics.settledSlot(world);
      if (slot) {
        state.slot = slot;
        state.mode = 'settled';
        accumulator = 0;
        emit('settled', { slot });
      }
    }
  }

  // === MAIN LOOP ===
  let pendingFrame = 0;

  function resize() {
    const bounds = document.body.getBoundingClientRect();
    const scale = Math.min(bounds.width / W, bounds.height / H);
    const dpr = window.devicePixelRatio || 1;

    canvas.style.width = `${W * scale}px`;
    canvas.style.height = `${H * scale}px`;
    canvas.width = Math.max(1, Math.round(W * scale * dpr));
    canvas.height = Math.max(1, Math.round(H * scale * dpr));

    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    render();
  }

  function scheduleResize() {
    if (pendingFrame) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      resize();
    });
  }

  window.addEventListener('resize', scheduleResize);
  window.addEventListener('orientationchange', scheduleResize);
  window.addEventListener('pageshow', scheduleResize);
  window.visualViewport?.addEventListener('resize', scheduleResize);

  if ('ResizeObserver' in window) {
    new ResizeObserver(scheduleResize).observe(document.body);
  }

  function frame(now) {
    const dt = lastTime ? Math.max(0, Math.min(0.1, (now - lastTime) / 1000)) : 0;
    lastTime = now;
    update(dt, now);
    render(now);
    requestAnimationFrame(frame);
  }

  window.FortuneGame = {
    reset, autoSwing, state, geometry, ctx, W, H, overlays
  };

  resize();
  preloadImages().then(() => render());

  if (Number.isInteger(target) && target >= 1 && target <= slots.length) {
    forcedPower = physics.findPowerForSlot(geometry, target);
  }

  if (params.get('auto') === '1') {
    autoTimer = setTimeout(() => {
      if (state.mode === 'idle') autoSwing();
    }, 1000);
  }

  requestAnimationFrame(frame);
})();