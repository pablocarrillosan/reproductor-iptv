// Convierte al vuelo lo que Chromium no sabe reproducir (sonido Dolby, DTS o
// MP2 y películas AVI). FFmpeg lee el canal y un servidor local, accesible solo
// desde este equipo y con una clave aleatoria, entrega el resultado.
// La imagen se copia sin tocarla siempre que se puede.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const http = require('node:http');

const PROBE_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 1_500;
const MAX_TRIES = 3;

function parseProbe(text) {
  const time = text.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const video = text.match(/Stream #.*?: Video: (\w+)(.*)/);
  const audio = text.match(/Stream #.*?: Audio: (\w+)/);
  return {
    duration: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0,
    videoCodec: video?.[1],
    // H.264 de 10 bits es la única variante de H.264 que Chromium no admite.
    copyVideo: /^(h264|hevc)$/.test(video?.[1]) && !(video[1] === 'h264' && /10(le|be)|High 10/.test(video[2])),
    height: Number(video?.[2].match(/\b\d{2,5}x(\d{2,5})\b/)?.[1] ?? 0),
    audioCodec: audio?.[1],
  };
}

function reasonFor(text) {
  if (/\b40[13]\b|Forbidden|Unauthorized/.test(text)) return 'denied';
  if (/\b(404|410)\b/.test(text)) return 'missing';
  if (/Invalid data found|could not find codec/i.test(text)) return 'format';
  return 'network';
}

function createConverter({ binary, platform = process.platform }) {
  let server = null;
  let session = null;
  const children = new Set();

  function run(args) {
    const child = spawn(binary, ['-hide_banner', '-nostdin', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    children.add(child);
    child.log = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => { child.log = (child.log + text).slice(-20_000); });
    child.done = new Promise((resolve) => {
      child.once('error', resolve);
      child.once('close', resolve);
    }).then(() => { children.delete(child); });
    return child;
  }

  // Se espera a que terminen para que el servidor libere la conexión: muchas
  // suscripciones solo permiten una a la vez.
  function stopAll() {
    const pending = [...children].map((child) => {
      child.kill('SIGKILL');
      return child.done;
    });
    return Promise.all(pending);
  }

  function inputArgs({ url, userAgent, referer }) {
    const args = ['-protocol_whitelist', 'http,https,tcp,tls'];
    if (userAgent) args.push('-user_agent', userAgent);
    if (referer) args.push('-referer', referer);
    return [...args, '-i', url];
  }

  function outputArgs({ mode, probe }) {
    const args = ['-map', '0:V:0', '-map', '0:a:0?'];
    if (mode === 'live' || probe.copyVideo) {
      args.push('-c:v', 'copy');
      if (probe?.videoCodec === 'hevc') args.push('-tag:v', 'hvc1');
    } else {
      const encoder = platform === 'win32'
        ? ['-c:v', 'h264_mf', '-pix_fmt', 'nv12']
        : ['-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-pix_fmt', 'yuv420p'];
      args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', ...encoder, '-b:v', probe.height > 720 ? '8M' : '4M', '-g', '50');
    }
    args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
    if (mode === 'live') return [...args, '-f', 'mpegts', 'pipe:1'];
    return [
      ...args,
      '-avoid_negative_ts', 'make_zero',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-frag_duration', '2000000',
      '-f', 'mp4', 'pipe:1',
    ];
  }

  async function serve(current, start, response) {
    let closed = false;
    let child = null;
    response.on('close', () => {
      closed = true;
      child?.kill('SIGKILL');
    });

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      await stopAll();
      if (closed || session !== current) break;
      const before = current.mode === 'movie'
        ? [...(start > 0 ? ['-noaccurate_seek', '-ss', String(start)] : []), '-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '5']
        : ['-analyzeduration', '3000000'];
      child = run([...before, ...inputArgs(current.source), ...outputArgs(current)]);
      child.stdout.on('data', () => {
        if (response.headersSent) return;
        response.writeHead(200, {
          'Content-Type': current.mode === 'movie' ? 'video/mp4' : 'video/mp2t',
          'Cache-Control': 'no-store',
        });
      });
      child.stdout.pipe(response, { end: false });
      await child.done;
      if (response.headersSent || closed) break;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
    if (!response.headersSent && !closed) response.writeHead(502);
    response.end();
  }

  async function listen() {
    if (server) return;
    server = http.createServer((request, response) => {
      const { pathname, searchParams } = new URL(request.url, 'http://localhost');
      if (request.method !== 'GET' || !session || pathname !== `/${session.key}`) {
        response.writeHead(404).end();
        return;
      }
      const start = Math.max(0, Number(searchParams.get('start')) || 0);
      serve(session, start, response).catch(() => response.destroy());
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
  }

  /** Prepara un canal. Devuelve la dirección local o el motivo del fallo. */
  async function open({ mode, ...source }) {
    if (!binary) return { error: 'unavailable' };
    if (!/^https?:\/\//i.test(source.url)) return { error: 'protocol' };
    const current = { mode, source, key: crypto.randomBytes(16).toString('hex') };
    session = current;
    await stopAll();
    await listen();

    if (mode === 'movie') {
      const child = run(inputArgs(source));
      const timer = setTimeout(() => child.kill('SIGKILL'), PROBE_TIMEOUT_MS);
      await child.done;
      clearTimeout(timer);
      if (session !== current) return { error: 'cancelled' };
      current.probe = parseProbe(child.log);
      if (!current.probe.videoCodec) return { error: reasonFor(child.log) };
    }
    const { duration = 0, videoCodec, audioCodec, copyVideo = true } = current.probe ?? {};
    return {
      url: `http://127.0.0.1:${server.address().port}/${current.key}`,
      duration,
      videoCodec,
      audioCodec,
      copyVideo,
    };
  }

  async function dispose() {
    session = null;
    server?.close();
    server?.closeAllConnections();
    server = null;
    await stopAll();
  }

  return { open, dispose };
}

module.exports = { createConverter, parseProbe };
