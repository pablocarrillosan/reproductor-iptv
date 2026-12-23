/* global iptv, createStream, createControls */

const ROW_HEIGHT = 52;
const ALL = 'all';
const FAVORITES = 'favorites';
const $ = (id) => document.getElementById(id);
const video = $('video');
const list = $('list');
const rows = $('rows');

const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  },
};

let playlist = null;
let visible = [];
let cursor = 0;
let playing = null;
const favorites = new Set(store.get('favorites', []));

// Los enlaces pueden cambiar al actualizar la lista; el grupo y el nombre, no.
const keyOf = (channel) => `${channel.group}\n${channel.name}`;
const isFavorite = (channel) => favorites.has(keyOf(channel));
const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const count = (n) => `${n.toLocaleString('es')} ${n === 1 ? 'canal' : 'canales'}`;

/* ---------- Lista ---------- */

function setStatus(element, text, isError = false) {
  element.textContent = text;
  element.classList.toggle('error', isError);
}

function showSetup() {
  $('setup-title').textContent = playlist ? 'Cambia tu lista' : 'Añade tu lista';
  $('setup-cancel').hidden = !playlist;
  $('setup-url').value = playlist?.url ?? '';
  setStatus($('setup-status'), '');
  $('player').hidden = true;
  $('setup').hidden = false;
  $('setup-url').select();
}

function showPlayer() {
  $('setup').hidden = true;
  $('player').hidden = false;
  render();
}

function describeSource() {
  const date = new Date(playlist.downloadedAt).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });
  setStatus($('source-status'), `${count(playlist.channels.length)}. Descargada el ${date}.`);
}

function usePlaylist(next) {
  playlist = next;
  playlist.channels.forEach((channel, index) => {
    channel.number = index + 1;
    channel.search = fold(channel.name);
    // Hasta la versión 1.1.0 los favoritos se guardaban por enlace.
    if (favorites.delete(channel.url)) favorites.add(keyOf(channel));
  });
  store.set('favorites', [...favorites]);

  const select = $('group');
  const previous = select.value;
  const groups = [...new Set(playlist.channels.map((channel) => channel.group))];
  select.replaceChildren(
    new Option('Todos los canales', ALL),
    new Option('Favoritos', FAVORITES),
    ...groups.map((group) => new Option(group, `group:${group}`)),
  );
  select.value = previous;
  if (select.selectedIndex < 0) select.value = ALL;

  if (playing) playing = playlist.channels.find((channel) => keyOf(channel) === keyOf(playing)) ?? playing;
  describeSource();
  applyFilters();
}

function applyFilters() {
  const query = fold($('search').value.trim());
  const group = $('group').value;
  visible = playlist.channels.filter((channel) => {
    if (group === FAVORITES && !isFavorite(channel)) return false;
    if (group.startsWith('group:') && channel.group !== group.slice(6)) return false;
    return !query || channel.search.includes(query);
  });

  cursor = Math.max(0, visible.indexOf(playing));
  const empty = !visible.length;
  list.hidden = empty;
  $('empty').hidden = !empty;
  $('empty').textContent = group === FAVORITES && !query
    ? 'Aún no tienes favoritos. Pon un canal y pulsa «Añadir a favoritos».'
    : 'Ningún canal coincide con la búsqueda.';
  list.scrollTop = Math.max(0, cursor * ROW_HEIGHT - list.clientHeight / 2);
  render();
}

// Solo se dibujan las filas que se ven: hay listas con más de 100.000 canales.
function render() {
  rows.style.height = `${visible.length * ROW_HEIGHT}px`;
  const first = Math.max(0, Math.floor(list.scrollTop / ROW_HEIGHT) - 4);
  const last = Math.min(visible.length, Math.ceil((list.scrollTop + list.clientHeight) / ROW_HEIGHT) + 4);
  const fragment = document.createDocumentFragment();
  for (let index = first; index < last; index++) fragment.append(createRow(visible[index], index));
  rows.replaceChildren(fragment);
  if (visible.length) list.setAttribute('aria-activedescendant', `row-${cursor}`);
}

function createRow(channel, index) {
  const row = document.createElement('div');
  row.id = `row-${index}`;
  row.className = 'row';
  row.classList.toggle('cursor', index === cursor);
  row.classList.toggle('playing', channel === playing);
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(channel === playing));
  row.dataset.index = index;
  row.style.top = `${index * ROW_HEIGHT}px`;

  const cell = (className, text) => {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    return span;
  };
  let logo = cell('logo', '');
  if (channel.logo) {
    logo = new Image();
    logo.className = 'logo';
    logo.alt = '';
    logo.addEventListener('error', () => { logo.style.visibility = 'hidden'; });
    logo.src = channel.logo;
  }
  const name = cell('name', channel.name);
  name.title = channel.name;
  row.append(cell('number', channel.number), logo, name, cell('star', isFavorite(channel) ? '★' : ''));
  return row;
}

function moveCursor(index) {
  if (!visible.length) return;
  cursor = Math.min(visible.length - 1, Math.max(0, index));
  const top = cursor * ROW_HEIGHT;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (top + ROW_HEIGHT > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW_HEIGHT - list.clientHeight;
  render();
}

/* ---------- Reproducción ---------- */

const ERRORS = {
  denied: 'El servidor ha rechazado este canal. Pulsa «Actualizar lista» y prueba otra vez: algunos enlaces dejan de valer al cambiar de red o con el tiempo. Si sigue igual, puede que la suscripción haya caducado o se esté usando en otro dispositivo.',
  missing: 'El servidor ya no tiene este canal en ese enlace. Pulsa «Actualizar lista» y prueba otra vez.',
  network: 'El canal no responde. Puede estar caído o que la suscripción no permita más conexiones.',
  timeout: 'El canal tarda demasiado en responder. Prueba otra vez o elige otro.',
  dolby: 'El sonido de este canal está en Dolby (AC3 o E-AC3) y el reproductor no lo admite. Prueba con «Abrir en VLC».',
  codec: 'Este canal usa un formato que el reproductor no admite. Prueba con «Abrir en VLC».',
  format: 'El servidor no ha enviado un vídeo que se pueda reproducir aquí. Pulsa «Actualizar lista» o prueba con «Abrir en VLC».',
  protocol: 'Este tipo de enlace solo se puede ver con «Abrir en VLC».',
};

function notify(text, isError = false) {
  setStatus($('notice'), text, isError);
}

const stream = createStream(video, iptv.convert, (state, reason) => {
  controls.setState(state);
  if (state === 'loading') notify('Conectando…');
  else if (state === 'reconnecting') notify('Se ha cortado. Reconectando…');
  else if (state === 'error') notify(ERRORS[reason], true);
  else notify('');
});

const controls = createControls({
  stage: $('stage'),
  video,
  stream,
  store,
  onZap: zap,
  onReplay: () => play(playing),
});

async function play(channel) {
  playing = channel;
  store.set('last', keyOf(channel));
  cursor = Math.max(0, visible.indexOf(channel));
  $('now').hidden = false;
  $('now-name').textContent = channel.name;
  $('now-group').textContent = channel.group;
  document.title = `${channel.name} - Reproductor IPTV`;
  video.hidden = false;
  updateFavoriteButton();
  render();

  stream.stop();
  controls.setChannel(channel);
  notify('Conectando…');
  await iptv.setStreamHeaders({ userAgent: channel.userAgent, referer: channel.referer });
  if (playing !== channel) return;
  try {
    stream.play(channel);
  } catch {
    controls.setState('error');
    notify('El enlace de este canal no es válido.', true);
  }
}

function zap(step) {
  if (!visible.length) return;
  const index = visible.indexOf(playing);
  const next = index < 0 ? cursor : (index + step + visible.length) % visible.length;
  moveCursor(next);
  play(visible[next]);
}

function updateFavoriteButton() {
  const active = isFavorite(playing);
  $('favorite').textContent = active ? '★ En favoritos' : '☆ Añadir a favoritos';
  $('favorite').setAttribute('aria-pressed', String(active));
}

/* ---------- Eventos ---------- */

$('setup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const fields = [$('setup-submit'), $('setup-url'), $('setup-cancel')];
  fields.forEach((control) => { control.disabled = true; });
  setStatus($('setup-status'), 'Descargando…');
  try {
    usePlaylist(await iptv.downloadPlaylist($('setup-url').value));
    showPlayer();
    list.focus();
  } catch (error) {
    setStatus($('setup-status'), error.message, true);
  } finally {
    fields.forEach((control) => { control.disabled = false; });
  }
});

$('setup-cancel').addEventListener('click', showPlayer);
$('change').addEventListener('click', () => {
  video.pause();
  showSetup();
});

$('refresh').addEventListener('click', async () => {
  const buttons = [$('refresh'), $('change')];
  buttons.forEach((button) => { button.disabled = true; });
  setStatus($('source-status'), 'Descargando…');
  try {
    usePlaylist(await iptv.downloadPlaylist(playlist.url));
  } catch (error) {
    setStatus($('source-status'), `${error.message} Se mantiene la lista guardada.`, true);
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
});

iptv.onProgress((bytes) => {
  const text = `Descargando… ${(bytes / 1e6).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
  if ($('setup-submit').disabled) setStatus($('setup-status'), text);
  else if ($('refresh').disabled) setStatus($('source-status'), text);
});

let searchTimer = 0;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilters, 120);
});
$('group').addEventListener('change', applyFilters);

list.addEventListener('scroll', render);
new ResizeObserver(render).observe(list);
list.addEventListener('click', (event) => {
  const row = event.target.closest('.row');
  if (row) play(visible[Number(row.dataset.index)]);
});
list.addEventListener('keydown', (event) => {
  const moves = { ArrowUp: cursor - 1, ArrowDown: cursor + 1, Home: 0, End: visible.length - 1 };
  if (event.key in moves) moveCursor(moves[event.key]);
  else if (event.key === 'Enter' && visible[cursor]) play(visible[cursor]);
  else return;
  event.preventDefault();
});

document.addEventListener('keydown', (event) => {
  if ($('player').hidden) return;
  if (event.key === 'PageDown') zap(1);
  else if (event.key === 'PageUp') zap(-1);
  else if (event.key === 'f' && event.ctrlKey && !document.fullscreenElement) $('search').focus();
  else if (!controls.handleKey(event)) return;
  event.preventDefault();
});

$('favorite').addEventListener('click', () => {
  if (!favorites.delete(keyOf(playing))) favorites.add(keyOf(playing));
  store.set('favorites', [...favorites]);
  updateFavoriteButton();
  if ($('group').value === FAVORITES) applyFilters();
  else render();
});

$('vlc').addEventListener('click', async () => {
  const { url, userAgent, referer } = playing;
  try {
    await iptv.openInVlc({ url, userAgent, referer });
    controls.setState('stopped');
    stream.stop(); // Muchas suscripciones solo permiten una conexión a la vez.
    notify('Abierto en VLC. Pulsa el canal para volver a verlo aquí.');
  } catch (error) {
    notify(error.message, true);
  }
});

/* ---------- Inicio ---------- */

(async () => {
  const saved = await iptv.loadPlaylist().catch(() => null);
  if (!saved) {
    showSetup();
    return;
  }
  usePlaylist(saved);
  showPlayer();
  notify('Elige un canal para empezar.');
  const lastKey = store.get('last', null);
  const last = saved.channels.find((channel) => keyOf(channel) === lastKey);
  if (last) {
    cursor = visible.indexOf(last);
    list.scrollTop = Math.max(0, cursor * ROW_HEIGHT - list.clientHeight / 2);
    render();
  }
  list.focus();
})();
