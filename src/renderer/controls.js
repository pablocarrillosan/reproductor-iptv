// Controles del reproductor: barra, menú, ratón y atajos de teclado.
// No sabe nada de formatos: para eso habla con stream.js.

/* exported createControls */

const HIDE_MS = 3_000;
const TOAST_MS = 1_200;
const CLICK_MS = 220;
const SEEK_SECONDS = 10;
const BEHIND_MS = 5_000;
const FITS = [
  { id: 'contain', label: 'Original' },
  { id: 'cover', label: 'Rellenar (recorta los bordes)' },
  { id: 'fill', label: 'Estirar' },
];

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const parts = [Math.floor(total / 60) % 60, total % 60];
  if (total >= 3600) parts.unshift(Math.floor(total / 3600));
  return parts.map((part, index) => (index ? String(part).padStart(2, '0') : part)).join(':');
}

const CODECS = [
  [/^(hvc1|hev1|hevc)/, 'HEVC (H.265)'],
  [/^(avc[13]|h264)/, 'H.264'],
  [/^mpeg4/, 'MPEG-4'],
  [/^av01/, 'AV1'],
  [/^vp0?9/, 'VP9'],
  [/^(mp3|mp4a\.(69|6b|40\.34))/i, 'MP3'],
  [/^mp4a/, 'AAC'],
  [/^aac/, 'AAC'],
  [/^(ac-3|ac3)/, 'Dolby AC3'],
  [/^(ec-3|eac3)/, 'Dolby E-AC3'],
  [/^dts/, 'DTS'],
];

function codecName(codec) {
  if (!codec) return '';
  const name = CODECS.find(([pattern]) => pattern.test(codec))?.[1] ?? codec;
  return /^(hvc1|hev1)\.2\./.test(codec) ? `${name}, 10 bits` : name;
}

const decimal = (value) => value.toLocaleString('es', { maximumFractionDigits: 1 });

function createControls({ stage, video, stream, store, onZap, onReplay }) {
  const get = (name) => document.getElementById(`c-${name}`);
  const [bar, seek, volume, live, menu] = ['bar', 'seek', 'volume', 'live', 'menu'].map(get);
  let state = 'stopped';
  let dragging = false;
  let hideTimer = 0;
  let toastTimer = 0;
  let clickTimer = 0;
  let waitTimer = 0;
  let pausedAt = 0;
  let behindMs = 0;
  let stalls = 0;
  let stalled = false;
  let infoTimer = 0;
  let samples = [];

  /* ---------- Mostrar y ocultar ---------- */

  function wake() {
    stage.classList.remove('idle');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(sleep, HIDE_MS);
  }

  function sleep() {
    const busy = state !== 'playing' || video.paused || dragging || !menu.hidden || bar.querySelector(':focus-visible');
    if (!busy) stage.classList.add('idle');
  }

  function toast(text, duration = TOAST_MS) {
    get('toast').textContent = text;
    get('toast').classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => get('toast').classList.remove('visible'), duration);
  }

  /* ---------- Acciones ---------- */

  const isLive = () => stream.isLive();
  const canSeek = () => state !== 'stopped' && !isLive() && Number.isFinite(stream.duration()) && stream.duration() > 0;

  function togglePlay() {
    if (bar.hidden) return;
    if (['error', 'stopped', 'ended'].includes(state)) onReplay();
    else if (state === 'loading' || state === 'reconnecting') return;
    else if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function setVolume(value) {
    video.volume = Math.min(1, Math.max(0, Math.round(value * 20) / 20));
    video.muted = false;
    toast(`Volumen ${Math.round(video.volume * 100)} %`);
  }

  function toggleMute() {
    if (video.volume === 0) return setVolume(0.5);
    video.muted = !video.muted;
    return toast(video.muted ? 'Silenciado' : `Volumen ${Math.round(video.volume * 100)} %`);
  }

  function seekBy(seconds) {
    if (!canSeek()) return;
    stream.seek(Math.min(stream.duration() - 1, Math.max(0, stream.position() + seconds)));
    toast(formatTime(stream.position()));
    updateTime();
    wake();
  }

  async function toggleFullscreen() {
    if (bar.hidden) return;
    if (document.fullscreenElement) await document.exitFullscreen();
    else await stage.requestFullscreen();
  }

  async function togglePip() {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      toast('No se puede abrir la ventana flotante ahora.', 2_500);
    }
  }

  function goLive() {
    behindMs = 0;
    pausedAt = 0;
    stream.goLive();
    video.play().catch(() => {});
    update();
  }

  /* ---------- Información del vídeo ---------- */

  function updateInfo() {
    const { totalVideoFrames: frames, droppedVideoFrames: dropped } = video.getVideoPlaybackQuality();
    const bytes = video.webkitVideoDecodedByteCount;
    // Tras un salto o una reconexión la medida anterior ya no sirve.
    const previous = samples.at(-1);
    if (previous && (video.currentTime < previous.time || video.currentTime > previous.time + 3 || bytes < previous.bytes)) samples = [];
    samples.push({ frames, bytes, time: video.currentTime });
    if (samples.length > 11) samples.shift();
    const elapsed = video.currentTime - samples[0].time;
    const fps = (frames - samples[0].frames) / elapsed;

    const bitrate = ((bytes - samples[0].bytes) * 8) / elapsed;

    const { videoCodec, audioCodec, convertedVideo, convertedAudio } = stream.info();
    const { buffered } = video;
    let ahead = 0;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= video.currentTime + 0.1) ahead = Math.max(0, buffered.end(i) - video.currentTime);
    }
    const playing = state === 'playing' && video.videoWidth;
    const values = {
      Resolución: playing && `${video.videoWidth} × ${video.videoHeight}`,
      Fluidez: playing && elapsed > 0.5 && fps > 0 && fps < 150 && `${Math.round(fps)} imágenes por segundo`,
      Vídeo: codecName(videoCodec) + (convertedVideo ? ', convertido' : ''),
      Audio: convertedAudio ? [codecName(audioCodec), 'convertido a AAC'].filter(Boolean).join(', ') : codecName(audioCodec),
      'Bits del vídeo': playing && elapsed > 0.5 && bitrate > 0 && `${decimal(bitrate / 1e6)} Mb/s`,
      'Margen cargado': playing && `${decimal(ahead)} s`,
      Cortes: playing && String(stalls),
      'Imágenes perdidas': playing && `${dropped} de ${frames}`,
    };
    const rows = Object.entries(values).filter(([, value]) => value);
    get('info').replaceChildren(...(rows.length ? rows : [['Sin datos todavía', '']]).flatMap(([name, value]) => {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = name;
      detail.textContent = value;
      return [term, detail];
    }));
  }

  function toggleInfo() {
    const show = get('info').hidden;
    get('info').hidden = !show;
    clearInterval(infoTimer);
    samples = [];
    if (!show) return;
    updateInfo();
    infoTimer = setInterval(updateInfo, 1_000);
  }

  /* ---------- Menú ---------- */

  function setFit(id) {
    stage.style.setProperty('--fit', id);
    store.set('fit', id);
  }

  function addGroup(title, name, options, selected, onSelect) {
    const group = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = title;
    group.append(legend);
    for (const { id, label } of options) {
      const row = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = name;
      radio.checked = id === selected;
      radio.addEventListener('change', () => onSelect(id));
      row.append(radio, label);
      group.append(row);
    }
    menu.append(group);
  }

  function openMenu() {
    menu.replaceChildren();
    addGroup('Imagen', 'fit', FITS, store.get('fit', 'contain'), setFit);
    const { audio, subtitles } = stream.tracks();
    if (audio?.list().length > 1) addGroup('Audio', 'audio', audio.list(), audio.get(), audio.set);
    if (subtitles?.list().length) {
      const options = [{ id: -1, label: 'Desactivados' }, ...subtitles.list()];
      addGroup('Subtítulos', 'subtitles', options, subtitles.get(), subtitles.set);
    }
    const row = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = !get('info').hidden;
    check.addEventListener('change', toggleInfo);
    row.className = 'separate';
    row.append(check, 'Información del vídeo (I)');
    menu.append(row);
    menu.hidden = false;
    get('settings').setAttribute('aria-expanded', 'true');
  }

  function closeMenu() {
    if (menu.hidden) return;
    if (menu.contains(document.activeElement)) stage.focus();
    menu.hidden = true;
    get('settings').setAttribute('aria-expanded', 'false');
    wake();
  }

  /* ---------- Pintar el estado ---------- */

  function label(name, text) {
    get(name).setAttribute('aria-label', text);
    get(name).title = text;
  }

  function fill(input, fraction) {
    input.style.setProperty('--fill', `${fraction * 100}%`);
  }

  function updateTime() {
    const seekable = canSeek();
    seek.hidden = !seekable;
    if (!seekable) {
      get('time').textContent = '';
      return;
    }
    const duration = stream.duration();
    seek.max = duration;
    if (!dragging) seek.value = stream.position();
    const position = Number(seek.value);
    const text = `${formatTime(position)} / ${formatTime(duration)}`;
    fill(seek, position / duration);
    seek.setAttribute('aria-valuetext', text);
    get('time').textContent = text;
  }

  function update() {
    const active = state === 'playing';
    const running = active && !video.paused;
    stage.classList.toggle('playing', running);
    label('play', running ? 'Pausar (Espacio)' : 'Reproducir (Espacio)');
    get('play').disabled = state === 'loading' || state === 'reconnecting';
    get('pip').disabled = !active;

    const behind = behindMs + (pausedAt ? Date.now() - pausedAt : 0) > BEHIND_MS;
    live.hidden = !(active && isLive());
    live.disabled = !behind;
    live.classList.toggle('behind', behind);
    live.textContent = behind ? 'Volver al directo' : 'En directo';
    updateTime();
  }

  function updateVolume() {
    const silent = video.muted || video.volume === 0;
    volume.value = silent ? 0 : video.volume;
    fill(volume, Number(volume.value));
    stage.classList.toggle('muted', silent);
    label('mute', silent ? 'Activar sonido (M)' : 'Silenciar (M)');
    store.set('volume', video.volume);
  }

  /* ---------- Eventos ---------- */

  // Al pulsar con el ratón, el foco se queda donde estaba: así la barra
  // espaciadora sigue pausando en vez de repetir el último botón.
  bar.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault();
  });
  const actions = {
    prev: () => onZap(-1),
    next: () => onZap(1),
    play: togglePlay,
    mute: toggleMute,
    live: goLive,
    pip: togglePip,
    full: toggleFullscreen,
    settings: () => (menu.hidden ? openMenu() : closeMenu()),
  };
  for (const [name, action] of Object.entries(actions)) get(name).addEventListener('click', action);

  volume.addEventListener('input', () => setVolume(Number(volume.value)));
  seek.addEventListener('input', () => {
    dragging = true;
    updateTime();
  });
  seek.addEventListener('change', () => {
    dragging = false;
    if (canSeek()) stream.seek(Number(seek.value));
    wake();
  });

  stage.addEventListener('mousemove', wake);
  stage.addEventListener('mouseleave', sleep);
  stage.addEventListener('focusin', wake);
  stage.addEventListener('wheel', (event) => {
    if (bar.hidden || menu.contains(event.target) || !event.deltaY) return;
    event.preventDefault();
    // Un panel táctil envía muchos pasos pequeños; una rueda, pocos y grandes.
    wheel += event.deltaY;
    if (Math.abs(wheel) < 40) return;
    setVolume(video.volume - Math.sign(wheel) * 0.05);
    wheel = 0;
  }, { passive: false });
  let wheel = 0;

  video.addEventListener('click', () => {
    clearTimeout(clickTimer);
    if (!menu.hidden) closeMenu();
    else clickTimer = setTimeout(togglePlay, CLICK_MS);
  });
  video.addEventListener('dblclick', () => {
    clearTimeout(clickTimer);
    toggleFullscreen();
  });
  document.addEventListener('mousedown', (event) => {
    if (!menu.contains(event.target) && !event.target.closest('#c-settings') && event.target !== video) closeMenu();
  });
  document.addEventListener('fullscreenchange', () => {
    const full = Boolean(document.fullscreenElement);
    label('full', full ? 'Salir de pantalla completa (F)' : 'Pantalla completa (F)');
    if (full) stage.focus();
    wake();
  });

  video.addEventListener('pause', () => {
    pausedAt = Date.now();
    update();
    wake();
  });
  video.addEventListener('play', () => {
    if (pausedAt) behindMs += Date.now() - pausedAt;
    pausedAt = 0;
    update();
    wake();
  });
  video.addEventListener('timeupdate', updateTime);
  video.addEventListener('durationchange', update);
  video.addEventListener('volumechange', updateVolume);
  video.addEventListener('waiting', () => {
    if (state === 'playing' && video.currentTime > 0 && !video.seeking && !video.paused && !stalled) {
      stalled = true;
      stalls++;
    }
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => { if (state === 'playing') toast('Cargando…', 60_000); }, 600);
  });
  for (const name of ['playing', 'emptied', 'pause', 'ratechange']) {
    video.addEventListener(name, () => {
      // Con velocidad 0 se está recuperando margen: el corte aún no ha terminado.
      if (video.playbackRate === 0 && !video.paused) return;
      stalled = false;
      clearTimeout(waitTimer);
      if (get('toast').textContent === 'Cargando…') get('toast').classList.remove('visible');
    });
  }
  // Mientras está en pausa no llegan eventos, pero el directo sigue avanzando.
  setInterval(() => { if (pausedAt && state === 'playing') update(); }, 1_000);

  // Teclas multimedia y botones de la ventana flotante.
  navigator.mediaSession.setActionHandler('previoustrack', () => onZap(-1));
  navigator.mediaSession.setActionHandler('nexttrack', () => onZap(1));

  /** Devuelve true si la tecla era un atajo del reproductor. */
  function handleKey(event) {
    const { key, target } = event;
    if (bar.hidden || event.ctrlKey || event.altKey || event.metaKey) return false;
    if (key === 'Escape' && !menu.hidden) {
      closeMenu();
      return true;
    }
    if (target.matches('input:not([type="range"]), select')) return false;
    const full = Boolean(document.fullscreenElement);
    if (key === ' ' && !target.matches('button')) togglePlay();
    else if (/^f$/i.test(key)) toggleFullscreen();
    else if (/^m$/i.test(key)) toggleMute();
    else if (/^i$/i.test(key)) toggleInfo();
    else if (key === 'ArrowLeft' && target !== volume) seekBy(-SEEK_SECONDS);
    else if (key === 'ArrowRight' && target !== volume) seekBy(SEEK_SECONDS);
    else if (key === 'ArrowUp' && full && target !== volume) setVolume(video.volume + 0.05);
    else if (key === 'ArrowDown' && full && target !== volume) setVolume(video.volume - 0.05);
    else return false;
    return true;
  }

  function setChannel(channel) {
    clearTimeout(clickTimer);
    dragging = false;
    stalls = 0;
    stalled = false;
    samples = [];
    behindMs = 0;
    pausedAt = 0;
    closeMenu();
    bar.hidden = false;
    get('title').textContent = `${channel.number}  ${channel.name}`;
    navigator.mediaSession.metadata = new MediaMetadata({ title: channel.name, artist: channel.group });
    setState('loading');
  }

  function setState(next) {
    // Tras un corte se vuelve a conectar al directo, así que ya no hay retraso.
    if (next === 'reconnecting') behindMs = 0;
    // «playing» también llega al terminar cada pausa o cada salto.
    const changed = state !== next;
    state = next;
    update();
    if (changed) wake();
  }

  video.volume = store.get('volume', 1);
  setFit(store.get('fit', 'contain'));
  updateVolume();
  update();

  return { setChannel, setState, handleKey };
}
