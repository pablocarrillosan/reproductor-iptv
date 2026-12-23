// Reproduce un enlace eligiendo el motor adecuado: HLS, MPEG-TS o el propio
// del navegador (MP4, MKV, WebM...). Si uno no sirve, prueba el siguiente. Lo que
// Chromium no admite pasa por el conversor de la aplicación (converter.js).

const START_TIMEOUT_MS = 20_000;
const CONVERT_TIMEOUT_MS = 40_000;
const RETRY_DELAY_MS = 2_000;
const MAX_RETRIES = 4;
// En los directos se espera a tener este margen para aguantar los baches de red.
const MARGIN_SECONDS = 3;
const MARGIN_MAX_WAIT_MS = 8_000;
const NO_ENGINE = { close() {} };

/* global Hls, mpegts */
/* exported createStream */

// Si el servidor falla o el códec no se admite, ningún otro motor lo va a
// arreglar, y cada intento gasta una conexión de la suscripción.
const FINAL_REASONS = ['network', 'denied', 'missing', 'codec', 'dolby'];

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
  if (extension === 'avi') return ['convertMovie'];
  if (['mp4', 'm4v', 'mkv', 'webm', 'mov'].includes(extension)) return ['native', 'convertMovie'];
  if (['mp3', 'aac', 'ogg'].includes(extension)) return ['native'];
  return ['mpegts', 'hls', 'native'];
}

/** onState recibe 'loading', 'playing', 'reconnecting', 'ended' o 'error' (con un motivo). */
function createStream(video, convert, onState) {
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

  function play({ url, userAgent, referer }) {
    stop();
    const attempt = {
      source: { url, userAgent, referer },
      engines: enginesFor(url),
      index: 0,
      retries: 0,
      started: false,
      reason: 'network',
      position: 0,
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
    video.addEventListener('ended', () => {
      if (!attempt.engine.incomplete?.()) onState('ended');
    }, { signal });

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
      attempt.reason = reason;
      attempt.position = attempt.engine.position?.() ?? video.currentTime;
      attempt.engine.close();
      attempt.engine = NO_ENGINE;

      // El vídeo se puede ver, pero no su sonido: se repite convertido.
      if (!name.startsWith('convert') && ['dolby', 'silent'].includes(reason)) {
        attempt.engines = [name === 'native' ? 'convertMovie' : 'convertLive'];
        attempt.index = 0;
        attempt.started = false;
        onState('loading');
        start(attempt, url);
      } else if (attempt.started && !['codec', 'dolby'].includes(reason) && attempt.retries < MAX_RETRIES) {
        attempt.retries++;
        onState('reconnecting');
        attempt.timer = setTimeout(() => start(attempt, url), RETRY_DELAY_MS);
      } else if (!attempt.started && !FINAL_REASONS.includes(reason) && attempt.index + 1 < attempt.engines.length) {
        attempt.index++;
        start(attempt, url);
      } else {
        onState('error', attempt.reason);
      }
    };

    const { position } = attempt;
    const converted = name.startsWith('convert');
    attempt.resumeAt = name === 'native' ? position : 0;
    attempt.timer = setTimeout(() => fail('timeout'), converted ? CONVERT_TIMEOUT_MS : START_TIMEOUT_MS);
    const open = {
      hls: openHls,
      mpegts: openMpegts,
      native: openNative,
      convertLive: () => openConverted(attempt.source, 'live', fail, position),
      convertMovie: () => openConverted(attempt.source, 'movie', fail, position),
    }[name];
    attempt.engine = open(url, fail, position);
    // Los fallos llegan por los eventos de cada motor.
    if (!attempt.engine.startsAlone) video.play().catch(() => {});
  }

  /** Avisa si pasan dos segundos de vídeo sin que se descodifique nada de audio. */
  function watchSilence(expectsAudio, fail) {
    let from = null;
    const timer = setInterval(() => {
      if (video.webkitAudioDecodedByteCount > 0) clearInterval(timer);
      else if (video.currentTime > 0 && !video.paused && !video.seeking) {
        from ??= video.currentTime;
        if (video.currentTime < from + 2) return;
        clearInterval(timer);
        if (expectsAudio()) fail('silent');
      }
    }, 250);
    return () => clearInterval(timer);
  }

  function openConverted(source, mode, fail, position) {
    let engine = null;
    let closed = false;
    let details = {};
    convert({ ...source, mode }).then((result) => {
      if (closed) return;
      if (result.error) {
        fail(result.error === 'unavailable' ? (mode === 'live' ? 'dolby' : 'format') : result.error);
        return;
      }
      details = result;
      engine = mode === 'live' ? openMpegts(result.url, fail) : openMovie(result, fail, position);
    }, () => fail('codec'));

    return {
      startsAlone: true,
      close() {
        closed = true;
        engine?.close();
      },
      isLive: () => mode === 'live',
      goLive: () => engine?.goLive?.(),
      incomplete: () => engine?.incomplete?.() ?? false,
      position: () => engine?.position?.() ?? position,
      duration: mode === 'movie' ? () => details.duration || NaN : undefined,
      seek: mode === 'movie' ? (time) => engine?.seek(time) : undefined,
      info: () => ({
        videoCodec: engine?.info?.().videoCodec ?? details.videoCodec,
        audioCodec: details.audioCodec,
        convertedVideo: details.copyVideo === false,
        convertedAudio: true,
      }),
    };
  }

  // Una película convertida llega como un flujo sin índice: para saltar a otro
  // punto se pide de nuevo desde ahí y se suma ese desplazamiento.
  function openMovie({ url, duration }, fail, position) {
    let offset = 0;
    let target = null;
    let timer = 0;
    const load = (start) => {
      offset = start;
      target = null;
      video.src = `${url}?start=${start.toFixed(2)}`;
      video.play().catch(() => {});
    };
    const now = () => target ?? offset + video.currentTime;
    const incomplete = () => duration > 0 && now() < duration - 10;
    const onError = () => fail(video.error?.code === MediaError.MEDIA_ERR_DECODE ? 'codec' : 'network');
    const onEnded = () => { if (incomplete()) fail('network'); };
    video.addEventListener('error', onError);
    video.addEventListener('ended', onEnded);
    load(position);
    return {
      close() {
        clearTimeout(timer);
        video.removeEventListener('error', onError);
        video.removeEventListener('ended', onEnded);
      },
      incomplete,
      position: now,
      seek(time) {
        target = time;
        clearTimeout(timer);
        timer = setTimeout(() => load(target), 300);
      },
    };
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
      info() {
        const level = hls.levels[hls.currentLevel];
        return { videoCodec: level?.videoCodec, audioCodec: level?.audioCodec };
      },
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
      let reason = 'codec';
      if (type === mpegts.ErrorTypes.NETWORK_ERROR) reason = reasonForStatus(info?.code);
      else if (detail === mpegts.ErrorDetails.MEDIA_FORMAT_UNSUPPORTED) reason = 'format';
      else if (/codecs=(ac-3|ec-3)/.test(info?.msg)) reason = 'dolby';
      // Cerrar el motor dentro de su propio evento lo deja a medias.
      setTimeout(() => fail(reason));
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

    let media = {};
    player.on(mpegts.Events.MEDIA_INFO, (info) => { media = info; });

    // Espera a tener margen antes de empezar y después de cada corte. Durante
    // un corte se congela con playbackRate para no confundirlo con una pausa.
    let margin = 0;
    const waitForMargin = (resume) => {
      clearInterval(margin);
      const since = Date.now();
      margin = setInterval(() => {
        const { buffered } = video;
        if (!buffered.length) return;
        const ahead = buffered.end(buffered.length - 1) - Math.max(video.currentTime, buffered.start(0));
        if (ahead < MARGIN_SECONDS && Date.now() - since < MARGIN_MAX_WAIT_MS) return;
        clearInterval(margin);
        resume();
      }, 100);
    };
    const onWaiting = () => {
      if (video.paused || video.playbackRate === 0) return;
      video.playbackRate = 0;
      waitForMargin(() => { video.playbackRate = 1; });
    };
    video.addEventListener('waiting', onWaiting);
    const stopWatching = watchSilence(() => Boolean(media.audioCodec), fail);

    player.attachMediaElement(video);
    player.load();
    waitForMargin(() => video.play().catch(() => {}));
    return {
      startsAlone: true,
      close() {
        clearInterval(drain);
        clearInterval(margin);
        stopWatching();
        video.removeEventListener('waiting', onWaiting);
        video.playbackRate = 1;
        player.destroy();
      },
      info: () => ({ videoCodec: media.videoCodec, audioCodec: media.audioCodec }),
      isLive: () => true,
      goLive() {
        const { buffered } = video;
        if (!buffered.length) return;
        // Se dejan unos segundos de margen para que no se corte enseguida.
        const edge = buffered.end(buffered.length - 1) - MARGIN_SECONDS - 0.5;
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
    const stopWatching = watchSilence(() => true, fail);
    return {
      close() {
        stopWatching();
        video.removeEventListener('error', onError);
      },
      isLive: () => video.duration === Infinity,
      goLive() {},
    };
  }

  return {
    play,
    stop,
    isLive: () => current?.engine.isLive?.() ?? false,
    goLive: () => current?.engine.goLive?.(),
    info: () => current?.engine.info?.() ?? {},
    duration: () => (current?.engine.duration ? current.engine.duration() : video.duration),
    position: () => current?.engine.position?.() ?? video.currentTime,
    seek(time) {
      if (current?.engine.seek) current.engine.seek(time);
      else video.currentTime = time;
    },
    /** Pistas que se pueden elegir. Solo las ofrecen los canales HLS. */
    tracks: () => ({ audio: current?.engine.audio, subtitles: current?.engine.subtitles }),
  };
}
