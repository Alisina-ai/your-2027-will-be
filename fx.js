(() => {
  'use strict';

  const game = window.FortuneGame;
  if (!game) return;

  const { W, H, geometry, overlays } = game;
  const { slots, tray } = geometry;
  const rec = new URLSearchParams(location.search).get('rec') === '1';
  const TAU = Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

  function read(key, fallback) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function save(key, value) {
    try {
      localStorage.setItem(key, String(value));
    } catch {}
  }

  let muted = read('fortune2027.muted', '0') === '1';
  let swings = Math.max(0, parseInt(read('fortune2027.swings', '0'), 10) || 0);
  let reveal = null;
  let pending = null;
  let particles = [];
  let lastFrame = 0;
  let ui = null;
  let toastTimer = 0;
  let buttonsVisible = false;
  let clipFailed = false;

  // Preload independent copies so the original tray remains untouched.
  const images = new Map();
  function getImage(slot) {
    if (!images.has(slot.src)) {
      const image = new Image();
      image.decoding = 'async';
      image.src = slot.src;
      images.set(slot.src, image);
    }
    return images.get(slot.src);
  }
  slots.forEach(getImage);

  function resolveSlot(value) {
    if (value && typeof value === 'object') {
      if (value.src && Number.isFinite(value.centerX)) return value;
      return slots.find(s => s.id === value.id) || slots[value.index];
    }
    if (typeof value === 'number') {
      return slots.find(s => s.id === value) || slots[value - 1];
    }
    return slots.find(s => String(s.id) === String(value)) ||
      slots[Number(value)];
  }

  // WebAudio: reusable noise buffer, short per-event envelopes.
  let audio = null;
  let master = null;
  let noiseBuffer = null;
  let lastImpact = -Infinity;

  function unlockAudio() {
    try {
      if (!audio) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audio = new AC();
        master = audio.createGain();
        master.gain.value = muted ? 0 : 0.72;
        master.connect(audio.destination);
        window.FortuneAudio = { ctx: audio, master };

        noiseBuffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
        const samples = noiseBuffer.getChannelData(0);
        for (let i = 0; i < samples.length; i++) {
          samples[i] = Math.random() * 2 - 1;
        }

        const silent = audio.createBufferSource();
        silent.buffer = audio.createBuffer(1, 1, audio.sampleRate);
        silent.connect(master);
        silent.start();
      }
      if (audio.state !== 'running') audio.resume().catch(() => {});
    } catch {}
  }

  window.addEventListener('pointerdown', unlockAudio, {
    capture: true, passive: true
  });

  function audible() {
    return !muted && audio && master && audio.state === 'running';
  }

  function envelope(time, duration, volume, attack = 0.002) {
    const node = audio.createGain();
    node.gain.setValueAtTime(0.0001, time);
    node.gain.linearRampToValueAtTime(volume, time + attack);
    node.gain.exponentialRampToValueAtTime(0.0001, time + duration);
    node.connect(master);
    return node;
  }

  function tone(freq, endFreq, duration, volume, delay = 0, type = 'sine') {
    const time = audio.currentTime + delay;
    const source = audio.createOscillator();
    source.type = type;
    source.frequency.setValueAtTime(freq, time);
    source.frequency.exponentialRampToValueAtTime(endFreq, time + duration);
    source.connect(envelope(time, duration, volume));
    source.start(time);
    source.stop(time + duration + 0.01);
  }

  function noise(freq, endFreq, duration, volume, q = 0.8, delay = 0) {
    const time = audio.currentTime + delay;
    const source = audio.createBufferSource();
    const filter = audio.createBiquadFilter();
    source.buffer = noiseBuffer;
    filter.type = 'bandpass';
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freq, time);
    filter.frequency.exponentialRampToValueAtTime(endFreq, time + duration);
    source.connect(filter);
    filter.connect(envelope(time, duration, volume));
    source.start(time, Math.random() * 0.4);
    source.stop(time + duration + 0.01);
  }

  function buzz(ms) {
    try {
      if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) { try { navigator.vibrate(ms); } catch (e) {} }
    } catch {}
  }

  function swingSound() {
    buzz(15);
    if (!audible()) return;
    noise(4200, 650, 0.105, 0.95);
    noise(1400, 350, 0.065, 0.55, 1.4);
    tone(180, 76, 0.11, 0.62);
    tone(920, 390, 0.04, 0.13);
  }

  function impactSound(event) {
    if (!audible()) return;
    const { speed, kind } = event.detail || {};
    const now = performance.now();
    if (!(speed >= 80) || now - lastImpact < 30) return;
    lastImpact = now;
    const level = clamp(speed / 2500, 0.035, 1);
    const freq = rand(600, 900);
    noise(2050, 720, 0.065, level * 0.8, 1.7);
    tone(freq, freq * 0.72, 0.085, level * 0.48);
    if (kind === 'slot-bottom' || kind === 'floor') {
      tone(230, 105, 0.14, level * 0.42);
    }
  }

  function revealSound() {
    buzz(40);
    if (!audible()) return;
    noise(8500, 480, 0.36, 1.05, 0.65);
    noise(1800, 6500, 0.17, 0.55, 1.1, 0.025);
    tone(260, 65, 0.15, 0.45);
    [659.25, 830.61, 1174.66].forEach((freq, i) => {
      const delay = 0.085 + i * 0.115;
      tone(freq, freq, 0.62, 0.23, delay);
      tone(freq * 2, freq * 2, 0.32, 0.065, delay);
      tone(freq * 3, freq * 3, 0.17, 0.022, delay);
    });
  }

  // Confetti is simulated in logical stage coordinates.
  const colors = ['#2EE6A6', '#F5E663', '#FFFFFF', '#19C2C9', '#B7F36B'];

  function burst() {
    particles = Array.from({ length: 320 }, (_, i) => {
      const top = i < 145;
      const angle = rand(-Math.PI, 0);
      const speed = rand(360, 1550);
      return {
        x: top ? rand(-40, W + 40) : 540 + rand(-95, 95),
        y: top ? rand(-630, -12) : 900 + rand(-75, 75),
        vx: top ? rand(-180, 180) : Math.cos(angle) * speed,
        vy: top ? rand(100, 490) : Math.sin(angle) * speed - rand(80, 430),
        size: rand(7, 17),
        color: colors[Math.floor(Math.random() * colors.length)],
        ribbon: Math.random() < 0.34,
        phase: rand(0, TAU),
        flutter: rand(4, 11),
        rotation: rand(0, TAU),
        spin: rand(-8, 8),
        drag: rand(0.65, 1.45),
        gravity: rand(760, 1180)
      };
    });
  }

  function drawConfetti(ctx, age, dt) {
    if (age >= 4.15) {
      particles.length = 0;
      return;
    }

    ctx.save();
    ctx.globalAlpha = clamp((4.15 - age) / 0.65);
    ctx.lineCap = 'round';

    for (const p of particles) {
      p.phase += p.flutter * dt;
      const wave = Math.sin(p.phase);
      p.vx += (wave * 210 - p.vx * p.drag) * dt;
      p.vy += (p.gravity - p.vy * p.drag * 0.78) * dt;
      p.x += (p.vx + wave * 46) * dt;
      p.y += p.vy * dt;
      p.rotation += (p.spin + wave * 1.8) * dt;

      if (p.y < -60 || p.y > H + 60 || p.x < -60 || p.x > W + 60) continue;

      const s = p.size;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      if (p.ribbon) {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.5 + s * 0.13;
        ctx.beginPath();
        ctx.moveTo(-s * 0.6, -s * 1.45);
        ctx.bezierCurveTo(
          s * (1.35 + wave * 0.45), -s,
          -s * (1.35 - wave * 0.45), s,
          s * 0.55, s * 1.45
        );
        ctx.stroke();
      } else {
        const width = s * (0.22 + Math.abs(wave) * 0.78);
        ctx.fillStyle = p.color;
        ctx.fillRect(-width / 2, -s * 0.58, width, s * 1.16);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function easeOutBack(t) {
    const u = t - 1;
    return 1 + 2.70158 * u * u * u + 1.70158 * u * u;
  }

  function drawReveal(ctx, age) {
    const { slot, image } = reveal;
    const t = clamp(age / 0.72);
    const k = easeOutBack(t);
    const x = slot.centerX + (540 - slot.centerX) * k;
    const y = slot.iconY + (710 - slot.iconY) * k;
    const size = tray.iconSize + (420 - tray.iconSize) * k;
    const tilt = (-8 * k + Math.sin(age * 15) * 9 * Math.exp(-age * 2.8)
      + Math.sin(age * 3.2) * 1.3 * t) * Math.PI / 180;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    ctx.shadowColor = 'rgba(0,0,0,.65)';
    ctx.shadowBlur = 32 * t;
    ctx.shadowOffsetY = 20 * t;
    if (image.complete && image.naturalWidth) {
      const ratio = Math.min(size / image.naturalWidth, size / image.naturalHeight);
      const w = image.naturalWidth * ratio;
      const h = image.naturalHeight * ratio;
      ctx.drawImage(image, -w / 2, -h / 2, w, h);
    } else {
      ctx.font = `${size * 0.86}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(slot.emoji || '✨', 0, 0);
    }
    ctx.restore();

    const fade = clamp((age - 0.42) / 0.35);
    if (fade > 0) {
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 92px system-ui, -apple-system, sans-serif';
      ctx.shadowColor = 'rgba(0,0,0,.95)';
      ctx.shadowBlur = 19;
      ctx.shadowOffsetY = 8;
      ctx.fillText(`${slot.label} ${slot.emoji}`, 540, 990 + 32 * (1 - fade), 1000);
      ctx.restore();
    }
  }

  function clearReveal() {
    pending = null;
    reveal = null;
    particles.length = 0;
    buttonsVisible = false;
    if (ui) {
      ui.actions.hidden = true;
      ui.toast.hidden = true;
      clearTimeout(toastTimer);
    }
  }

  function toast(message) {
    if (!ui) return;
    clearTimeout(toastTimer);
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, 2000);
  }

  async function shareResult() {
    if (!reveal) return;
    const { label, emoji } = reveal.slot;
    const url = location.origin + location.pathname;
    const text = `My 2027 will be… ${label} ${emoji}! Try yours:`;

    if (navigator.share) {
      try {
        await navigator.share({ title: 'Your 2027 will be…', text, url });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      toast('Link copied');
    } catch {
      const field = document.createElement('textarea');
      field.setAttribute('data-game-ui', '');
      field.value = `${text} ${url}`;
      field.style.cssText = 'position:fixed;left:0;top:0;opacity:0;font-size:16px';
      document.body.appendChild(field);
      field.focus();
      field.select();
      field.setSelectionRange(0, field.value.length);
      let copied = false;
      try { copied = document.execCommand('copy'); } catch {}
      field.remove();
      if (copied) toast('Link copied');
      else window.prompt('Copy your result:', `${text} ${url}`);
    }
  }

  function shareClip() {
    const recorder = window.FortuneRecorder;
    const blob = recorder?.lastBlob;
    if (!reveal || !blob) return;

    const { label, emoji } = reveal.slot;
    const type = (blob.type || recorder.mime).split(';')[0];
    const extension = type === 'video/mp4' ? 'mp4' : 'webm';
    const name = `my-2027-${label}.${extension}`;

    function download() {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast('Clip saved');
    }

    try {
      const file = new File([blob], name, { type });
      const files = [file];
      if (navigator.share && navigator.canShare?.({ files })) {
        navigator.share({
          files,
          title: 'Your 2027 will be…',
          text: `My 2027 will be… ${label} ${emoji}! Try yours: ${location.origin + location.pathname}`
        }).catch(err => {
          if (err.name !== 'AbortError') download();
        });
        return;
      }
    } catch {
      // Fall back to saving the clip when file sharing is unavailable.
    }
    download();
  }

  function createUI() {
    const style = document.createElement('style');
    style.setAttribute('data-game-ui', '');
    style.textContent = `
      #fortune-fx {
        position:fixed; z-index:1000; pointer-events:none;
        font-family:system-ui,-apple-system,sans-serif;
        color:white; text-align:center; user-select:none;
        -webkit-user-select:none; -webkit-tap-highlight-color:transparent;
        --u:min(1vw,.5625vh);
      }
      #fortune-fx * { box-sizing:border-box; }
      #fortune-fx [hidden] { display:none!important; }
      #fortune-fx button {
        font:inherit; font-weight:750; cursor:pointer; pointer-events:auto;
        touch-action:manipulation; border:0; appearance:none;
        -webkit-appearance:none; color:#111; background:#fff;
        border-radius:999px; white-space:nowrap;
        transition:transform .15s;
      }
      #fortune-fx button:active { transform:scale(.94); }
      #fortune-fx .fx-count,#fortune-fx .fx-mute {
        position:absolute; top:max(1.5%,env(safe-area-inset-top,0px));
      }
      #fortune-fx .fx-count {
        left:max(3%,env(safe-area-inset-left,0px)); opacity:.7;
        font-size:clamp(10px,calc(var(--u)*2.8),15px);
        line-height:44px; font-weight:600;
      }
      #fortune-fx .fx-mute {
        right:max(2%,env(safe-area-inset-right,0px));
        width:44px; height:44px; padding:0; background:#ffffff12;
        color:white; font-size:clamp(16px,calc(var(--u)*4.6),23px);
      }
      #fortune-fx .fx-hint,#fortune-fx .fx-toast {
        position:absolute; left:50%; transform:translateX(-50%);
        white-space:nowrap; padding:.7em 1.2em; border-radius:999px;
        background:#111d; box-shadow:0 2px 14px #0003;
        font-size:clamp(11px,calc(var(--u)*3.45),19px); font-weight:650;
      }
      #fortune-fx .fx-hint {
        top:47%;
        animation:fortune-pulse 2s ease-in-out infinite;
      }
      @keyframes fortune-pulse {
        0%,100% { opacity:.76; transform:translateX(-50%) scale(.98); }
        50% { opacity:1; transform:translateX(-50%) scale(1.025); }
      }
      #fortune-fx .fx-actions {
        position:absolute; bottom:30.25%; left:50%; transform:translateX(-50%);
        display:grid; grid-template-columns:auto auto; align-items:center;
        gap:calc(var(--u)*2) calc(var(--u)*3);
        animation:fortune-enter .35s ease-out both;
      }
      @keyframes fortune-enter {
        from { opacity:0; transform:translateX(-50%) scale(.94); }
      }
      #fortune-fx .fx-actions button {
        padding:0 1.5em; height:calc(var(--u)*11.5);
        font-size:min(calc(var(--u)*3.9),22px);
        box-shadow:0 4px 18px #0005; border:2px solid white;
      }
      #fortune-fx .fx-actions .fx-share { color:white; background:#111c; }
      #fortune-fx .fx-actions .fx-clip {
        grid-column:1 / -1; justify-self:center;
        background:#2EE6A6; border-color:#2EE6A6;
      }
      #fortune-fx .fx-actions .fx-clip:disabled {
        background:#222; color:#ddd; border-color:#888; cursor:default;
      }
      #fortune-fx .fx-toast {
        bottom:45%; max-width:94%; width:max-content; white-space:normal;
        font-size:clamp(10px,calc(var(--u)*3),16px);
      }
      #fortune-fx .fx-footer {
        position:absolute; width:100%; opacity:.55; white-space:nowrap;
        bottom:max(1.3%,env(safe-area-inset-bottom,0px));
        font-size:clamp(8px,calc(var(--u)*2.35),13px);
        text-shadow:0 1px 3px #000;
      }
      @media (prefers-reduced-motion:reduce) {
        #fortune-fx .fx-hint,#fortune-fx .fx-actions { animation:none; }
      }
    `;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'fortune-fx';
    root.setAttribute('data-game-ui', '');
    document.body.appendChild(root);

    function el(tag, cls, text, parent = root) {
      const node = document.createElement(tag);
      node.className = `fx-${cls}`;
      node.setAttribute('data-game-ui', '');
      if (tag === 'button') node.type = 'button';
      if (text) node.textContent = text;
      parent.appendChild(node);
      return node;
    }

    const count = el('div', 'count', `Swings: ${swings}`);
    const mute = el('button', 'mute');
    const hint = el('div', 'hint', 'Hold to charge • Release to swing');
    const actions = el('div', 'actions');
    const again = el('button', 'again', 'Swing again', actions);
    const share = el('button', 'share', 'Share', actions);
    if (window.FortuneRecorder?.supported) {
      const clip = el('button', 'clip', 'Preparing clip…', actions);
      clip.disabled = true;
      clip.addEventListener('click', shareClip);
      window.addEventListener('fortune:reset', () => {
        clipFailed = false;
        clip.hidden = false;
        clip.disabled = true;
        clip.textContent = 'Preparing clip…';
      });
      window.addEventListener('fortune:clipready', event => {
        clipFailed = !event.detail?.blob?.size;
        clip.hidden = clipFailed;
        clip.disabled = false;
        clip.textContent = clipFailed ? '🎬 Save clip' : '🎬 Share clip';
        if (clipFailed && buttonsVisible) {
          toast('Clip not supported in this browser — open in Safari');
        }
      });
    }
    const notice = el('div', 'toast');
    notice.setAttribute('role', 'status');
    el('div', 'footer', 'Built with GPT-6.3 Astra on GMI Cloud');
    actions.hidden = notice.hidden = true;

    function updateMute() {
      mute.textContent = muted ? '🔇' : '🔊';
      mute.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
      mute.setAttribute('aria-pressed', String(muted));
    }
    updateMute();

    mute.addEventListener('click', () => {
      muted = !muted;
      save('fortune2027.muted', muted ? 1 : 0);
      if (!muted) unlockAudio();
      if (master) master.gain.setTargetAtTime(muted ? 0 : 0.72, audio.currentTime, 0.01);
      updateMute();
    });

    again.addEventListener('click', () => {
      clearReveal();
      game.reset();
    });
    share.addEventListener('click', shareResult);

    function layout() {
      const r = game.ctx.canvas.getBoundingClientRect();
      const width = r.width || window.innerWidth;
      const height = r.height || window.innerHeight;
      const scale = Math.min(width / W, height / H);
      Object.assign(root.style, {
        left: `${r.left + (width - W * scale) / 2}px`,
        top: `${r.top + (height - H * scale) / 2}px`,
        width: `${W * scale}px`,
        height: `${H * scale}px`
      });
      root.style.setProperty('--u', `${W * scale / 100}px`);
    }
    layout();
    window.addEventListener('resize', layout);
    window.visualViewport?.addEventListener('resize', layout);
    if (window.ResizeObserver) new ResizeObserver(layout).observe(game.ctx.canvas);

    return { count, hint, actions, toast: notice };
  }

  if (!rec) ui = createUI();

  window.addEventListener('fortune:swing', () => {
    clearReveal();
    swings++;
    save('fortune2027.swings', swings);
    if (ui) ui.count.textContent = `Swings: ${swings}`;
    swingSound();
  });

  window.addEventListener('fortune:impact', impactSound);

  window.addEventListener('fortune:settled', event => {
    if (pending || reveal) return;
    const slot = resolveSlot(event.detail?.slot ?? game.state.slot);
    if (!slot) return;
    pending = { slot, image: getImage(slot), at: performance.now() + 250 };
  });

  overlays.push((ctx) => {
    const now = performance.now();
    const dt = clamp((now - lastFrame) / 1000, 0, 0.05);
    lastFrame = now;

    const idle = game.state.mode === 'idle';
    if (idle && (pending || reveal)) clearReveal();
    if (ui && ui.hint.hidden === idle) ui.hint.hidden = !idle;

    if (pending && now >= pending.at) {
      reveal = { slot: pending.slot, image: pending.image, start: now };
      pending = null;
      burst();
      revealSound();
    }

    if (!reveal) return;
    const age = (now - reveal.start) / 1000;

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    drawReveal(ctx, age);
    if (particles.length) drawConfetti(ctx, age, dt);
    ctx.restore();

    if (ui && !buttonsVisible && age >= 1.2) {
      buttonsVisible = true;
      ui.actions.hidden = false;
      if (clipFailed) toast('Clip not supported in this browser — open in Safari');
    }
  });
})();