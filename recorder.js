(() => {
  'use strict';

  const canvas = document.getElementById('game');
  const types = [
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm'
  ];

  const mime = typeof window.MediaRecorder === 'function'
    && typeof canvas?.captureStream === 'function'
    && typeof MediaRecorder.isTypeSupported === 'function'
    ? types.find(type => MediaRecorder.isTypeSupported(type)) || ''
    : '';

  let current = null;
  let stopTimer = 0;

  const api = window.FortuneRecorder = {
    supported: Boolean(mime),
    start,
    stop,
    lastBlob: null,
    mime
  };

  if (!api.supported) return;

  function finish(session, blob) {
    if (session.finished) return;
    session.finished = true;

    if (session.destination) {
      try { session.master.disconnect(session.destination); } catch {}
    }
    for (const track of session.stream?.getTracks() || []) {
      track.stop();
    }
    session.chunks.length = 0;

    if (current === session) {
      clearTimeout(stopTimer);
      current = null;
      api.lastBlob = blob;
      if (blob) api.mime = blob.type;
      window.dispatchEvent(new CustomEvent('fortune:clipready', {
        detail: { blob }
      }));
    }
    session.resolve(blob);
  }

  function discard() {
    clearTimeout(stopTimer);
    const previous = current;
    current = null;
    api.lastBlob = null;
    api.mime = mime;
    if (previous) stopSession(previous);
  }

  function start() {
    if (!api.supported) return false;
    discard();

    const session = {
      recorder: null,
      stream: null,
      destination: null,
      master: null,
      chunks: [],
      stopping: false,
      finished: false
    };
    session.promise = new Promise(resolve => { session.resolve = resolve; });
    current = session;

    try {
      // Capture the backing canvas directly, without resizing or extra draws.
      session.stream = canvas.captureStream(30);

      const audio = window.FortuneAudio;
      if (audio?.ctx && audio.master) {
        try {
          session.master = audio.master;
          session.destination = audio.ctx.createMediaStreamDestination();
          session.master.connect(session.destination);
          for (const track of session.destination.stream.getAudioTracks()) {
            session.stream.addTrack(track);
          }
        } catch {
          // Video-only recording is still useful without WebAudio capture.
        }
      }

      const recorder = new MediaRecorder(session.stream, { mimeType: mime });
      session.recorder = recorder;

      recorder.ondataavailable = event => {
        if (!session.finished && event.data?.size) {
          session.chunks.push(event.data);
        }
      };

      recorder.onerror = () => finish(session, null);
      recorder.onstop = () => {
        if (session.finished) return;
        const type = recorder.mimeType || session.chunks[0]?.type || mime;
        const blob = session.chunks.length
          ? new Blob(session.chunks, { type })
          : null;
        finish(session, blob);
      };

      recorder.start();
      return true;
    } catch {
      finish(session, null);
      return false;
    }
  }

  function stopSession(session) {
    if (!session.stopping && !session.finished) {
      session.stopping = true;
      try {
        if (session.recorder?.state !== 'inactive') {
          session.recorder.stop();
        }
      } catch {
        finish(session, null);
      }
    }
    return session.promise;
  }

  function stop() {
    clearTimeout(stopTimer);
    return current ? stopSession(current) : Promise.resolve(api.lastBlob);
  }

  window.addEventListener('fortune:swing', start);
  window.addEventListener('fortune:reset', discard);
  window.addEventListener('fortune:settled', () => {
    if (!current) return;
    clearTimeout(stopTimer);
    stopTimer = setTimeout(stop, 2500);
  });
})();