(() => {
  'use strict';

  const video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.hidden = true;
  video.setAttribute('playsinline', '');
  document.body.appendChild(video);

  let stream = null;
  let pending = false;
  let generation = 0;

  function stop() {
    generation++;
    pending = false;
    video.pause();
    video.srcObject = null;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
  }

  async function start() {
    if (stream || pending || !navigator.mediaDevices?.getUserMedia) return;
    const request = ++generation;
    pending = true;

    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1080 },
          height: { ideal: 1920 }
        },
        audio: false
      });

      if (request !== generation) {
        media.getTracks().forEach(track => track.stop());
        return;
      }

      stream = media;
      video.srcObject = media;
      media.getVideoTracks().forEach(track => {
        track.addEventListener('ended', () => {
          if (stream === media) stop();
        });
      });
      await video.play();
    } catch {
      if (request === generation) stop();
    } finally {
      if (request === generation) pending = false;
    }
  }

  function draw(ctx, W, H) {
    if (!stream || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

    const scale = Math.max(W / video.videoWidth, H / video.videoHeight);
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;

    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, (W - width) / 2, (H - height) / 2, width, height);
    ctx.restore();
  }

  window.FortuneCamera = {
    start,
    stop,
    get on() { return !!stream; },
    draw
  };

  window.addEventListener('pointerdown', event => {
    if (event.target.closest?.('.fx-camera')) return;
    if (new URLSearchParams(location.search).get('cam') === '0') return;
    try {
      if (localStorage.getItem('fortune-cam') === '0') return;
    } catch {}
    start();
  }, { capture: true, passive: true, once: true });

  window.addEventListener('pagehide', stop);
})();