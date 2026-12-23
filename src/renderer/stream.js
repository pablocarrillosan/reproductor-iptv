// Reproduce un enlace eligiendo el motor adecuado: HLS, MPEG-TS o el propio
// del navegador (MP4, MKV, WebM...). Si uno no sirve, prueba el siguiente.

const START_TIMEOUT_MS = 20_000;
const RETRY_DELAY_MS = 2_000;
const MAX_RETRIES = 4;
const NO_ENGINE = { close() {} };

/* global Hls, mpegts */
/* exported createStream */

// Si el servidor no responde o rechaza el enlace, ningún otro motor lo va a
// arreglar, y cada intento gasta una conexión de la suscripción.
const SERVER_REASONS = ['network', 'denied', 'missing'];

function reasonForStatus(status) {
  if (status === 401 || status === 403) return 'denied';
  if (status === 404 || status === 410) return 'missing';
  return 'network';
}

function enginesFor(url) {
  const { protocol, pathname, search } = new URL(url);
  if (!/^https?:$/.test(protocol)) return [];
  const extension = (pathname.match(/\.(\w+)$/)?.[1] || '').toLowerCase();
  if (extension === 'm3u8' || /m3u8/i.test(search)) return ['hls'];
  if (extension === 'ts') return ['mpegts', 'hls'];
  if (['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'mp3', 'aac', 'ogg'].includes(extension)) return ['native'];
  return ['mpegts', 'hls', 'native'];
}

/** onState recibe 'loading', 'playing', 'reconnecting', 'ended' o 'error' (con un motivo). */
function createStream(video, onState) {
  let current = null;

  function stop() {
    if (!current) return;
    clearTimeout(current.timer);
    current.engine.close();
    current.abort.abort();
    current = null;
    video.removeAttribute('src');
    video.load();
  }

  function play(url) {
    stop();
    const attempt = {
      engines: enginesFor(url),
      index: 0,
      retries: 0,
      started: false,
      reason: 'network',
      timer: 0,
      engine: NO_ENGINE,
      abort: new AbortController(),
    };
    current = attempt;
    if (!attempt.engines.length) {
      onState('error', 'protocol');
      return;
    }

    const { signal } = attempt.abort;
    video.addEventListener('playing', () => {
      attempt.started = true;
      clearTimeout(attempt.timer);
      onState('playing');
    }, { signal });
    video.addEventListener('timeupdate', () => {
      // Solo se perdonan los cortes anteriores si de verdad ha vuelto a avanzar.
      if (video.currentTime > attempt.resumeAt + 5) attempt.retries = 0;
    }, { signal });
    video.addEventListener('ended', () => onState('ended'), { signal });

    onState('loading');
    start(attempt, url);
  }

  function start(attempt, url) {
    const name = attempt.engines[attempt.index];
    let failed = false;
    const fail = (reason) => {
      if (failed || current !== attempt) return;
      failed = true;
      clearTimeout(attempt.timer);
      // Un formato no admitido dice más que el fallo del último motor probado.
      if (attempt.reason !== 'codec') attempt.reason = reason;
      attempt.engine.close();
      attempt.engine = NO_ENGINE;

      if (attempt.started && reason !== 'codec' && attempt.retries < MAX_RETRIES) {
        attempt.retries++;
        onState('reconnecting');
        attempt.timer = setTimeout(() => start(attempt, url), RETRY_DELAY_MS);
      } else if (!attempt.started && !SERVER_REASONS.includes(reason) && attempt.index + 1 < attempt.engines.length) {
        attempt.index++;
        start(attempt, url);
      } else {
        onState('error', attempt.reason);
      }
    };

    const position = name === 'native' && attempt.started ? video.currentTime : 0;
    attempt.resumeAt = position;
    attempt.timer = setTimeout(() => fail('timeout'), START_TIMEOUT_MS);
    attempt.engine = { hls: openHls, mpegts: openMpegts, native: openNative }[name](url, fail, position);
    video.play().catch(() => {}); // Los fallos llegan por los eventos de cada motor.
  }

  function openHls(url, fail) {
    const hls = new Hls();
    let recovered = false;
    let live = false;
    hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => { live = data.details.live; });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        const unsupported = /codec|bufferAdd/i.test(data.details);
        if (recovered || unsupported) return fail('codec');
        recovered = true;
        return hls.recoverMediaError();
      }
      if (data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR) return fail('format');
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) return fail(reasonForStatus(data.response?.code));
      return fail('codec');
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    const describe = (track, index) => ({ id: index, label: track.name || track.lang || `Pista ${index + 1}` });
    return {
      close: () => hls.destroy(),
      isLive: () => live,
      goLive: () => { if (hls.liveSyncPosition) video.currentTime = hls.liveSyncPosition; },
      audio: {
        list: () => hls.audioTracks.map(describe),
        get: () => hls.audioTrack,
        set: (id) => { hls.audioTrack = id; },
      },
      subtitles: {
        list: () => hls.subtitleTracks.map(describe),
        get: () => hls.subtitleTrack,
        set: (id) => { hls.subtitleTrack = id; },
      },
    };
  }

  function openMpegts(url, fail) {
    const player = mpegts.createPlayer(
      { type: 'mpegts', isLive: true, url },
      { autoCleanupSourceBuffer: true, enableWorker: false },
    );
    player.on(mpegts.Events.ERROR, (type, detail, info) => {
      if (type === mpegts.ErrorTypes.NETWORK_ERROR) fail(reasonForStatus(info?.code));
      else fail(detail === mpegts.ErrorDetails.MEDIA_FORMAT_UNSUPPORTED ? 'format' : 'codec');
    });
    // Un directo no termina: si el servidor cierra la conexión, es un corte.
    player.on(mpegts.Events.LOADING_COMPLETE, () => {
      const check = () => {
        const { buffered } = video;
        const left = buffered.length ? buffered.end(buffered.length - 1) - video.currentTime : 0;
        if (left < 0.5) fail('network');
      };
      drain = setInterval(check, 500);
    });
    let drain = 0;
    player.attachMediaElement(video);
    player.load();
    return {
      close() {
        clearInterval(drain);
        player.destroy();
      },
      isLive: () => true,
      goLive() {
        const { buffered } = video;
        if (!buffered.length) return;
        // Se dejan unos segundos de margen para que no se corte enseguida.
        const edge = buffered.end(buffered.length - 1) - 3;
        if (edge > video.currentTime) video.currentTime = edge;
      },
    };
  }

  function openNative(url, fail, position) {
    const onError = () => {
      const network = video.error?.code === MediaError.MEDIA_ERR_NETWORK;
      fail(network ? 'network' : 'format');
    };
    video.addEventListener('error', onError);
    video.src = url;
    if (position) video.currentTime = position;
    return {
      close: () => video.removeEventListener('error', onError),
      isLive: () => video.duration === Infinity,
      goLive() {},
    };
  }

  return {
    play,
    stop,
    isLive: () => current?.engine.isLive?.() ?? false,
    goLive: () => current?.engine.goLive?.(),
    /** Pistas que se pueden elegir. Solo las ofrecen los canales HLS. */
    tracks: () => ({ audio: current?.engine.audio, subtitles: current?.engine.subtitles }),
  };
}
