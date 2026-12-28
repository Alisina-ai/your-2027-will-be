(() => {
  'use strict';

  const canvas = document.getElementById('game');
  const webkit = /AppleWebKit/i.test(navigator.userAgent)
    && !/Chrome\/|Chromium\/|Edg\//i.test(navigator.userAgent);
  const types = [
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm'
  ];
  if (webkit) types.unshift(types.splice(1, 1)[0]);

  function debug(...args) {
    console.debug('[FortuneRecorder]', ...args);
  }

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

  debug('supported:', api.supported, 'mime:', mime);
  if (!api.supported) return;

  function removeAudio(session) {
    if (session.destination) {
      try { session.master.disconnect(session.destination); } catch {}
      for (const track of session.destination.stream.getAudioTracks()) {
        try { session.stream.removeTrack(track); } catch {}
        track.stop();
      }
      session.destination = null;
    }
  }

  function finish(session, blob) {
    if (session.finished) return;
    session.finished = true;
    clearTimeout(session.watchdog);
    debug('finished', blob ? `${blob.size} bytes (${blob.type})` : 'no usable blob');

    removeAudio(session);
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
        detail: blob ? { blob } : { blob: null, error: true }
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
      watchdog: 0,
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
        } catch (err) {
          debug('audio capture unavailable', err);
          removeAudio(session);
        }
      }

      return startRecorder(session);
    } catch (err) {
      debug('capture failed', err);
      finish(session, null);
      return false;
    }
  }

  function startRecorder(session) {
    let recorder;

    function failed(err) {
      if (session.finished || (recorder && session.recorder !== recorder)) return false;
      debug('recorder error', err);
      if (!session.stopping && session.stream.getAudioTracks().length) {
        debug('retrying video-only');
        session.recorder = null;
        if (recorder && recorder.state !== 'inactive') {
          try { recorder.stop(); } catch {}
        }
        removeAudio(session);
        session.chunks.length = 0;
        return startRecorder(session);
      }
      finish(session, null);
      return false;
    }

    try {
      try {
        recorder = new MediaRecorder(session.stream, { mimeType: mime });
      } catch (err) {
        debug('MIME rejected, retrying browser default', err);
        recorder = new MediaRecorder(session.stream);
      }
      session.recorder = recorder;

      recorder.onstart = () => debug('started', recorder.state, recorder.mimeType);
      recorder.ondataavailable = event => {
        if (session.finished || session.recorder !== recorder) return;
        debug('dataavailable', event.data?.size || 0, 'bytes');
        if (event.data?.size) session.chunks.push(event.data);
      };

      recorder.onerror = event => failed(event.error || event);
      recorder.onstop = () => {
        if (session.finished || session.recorder !== recorder) return;
        debug('stopped', recorder.state, 'chunks:', session.chunks.length);
        const type = recorder.mimeType || session.chunks[0]?.type || mime;
        const blob = session.chunks.length
          ? new Blob(session.chunks, { type })
          : null;
        finish(session, blob);
      };

      debug('starting', recorder.mimeType, 'audio:', session.stream.getAudioTracks().length);
      recorder.start(500);
      return true;
    } catch (err) {
      return failed(err);
    }
  }

  function stopSession(session) {
    if (!session.stopping && !session.finished) {
      session.stopping = true;
      session.watchdog = setTimeout(() => {
        debug('stop watchdog expired');
        finish(session, null);
      }, 4000);

      const recorder = session.recorder;
      debug('stop requested', recorder?.state);
      try {
        if (recorder?.state === 'recording') {
          try {
            recorder.requestData();
          } catch (err) {
            debug('requestData failed', err);
          }
        }
        if (recorder && recorder.state !== 'inactive') {
          recorder.stop();
        }
      } catch (err) {
        debug('stop failed', err);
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