// Descarga la lista y la guarda en disco. Solo se usa la red al añadir una
// lista o al pedir expresamente que se actualice.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createParser } = require('./m3u');

const STALL_MS = 60_000;

class UserError extends Error {}

function normalizeUrl(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    throw new UserError('El enlace no es válido. Tiene que empezar por http:// o https://.');
  }
  if (!/^https?:$/.test(url.protocol)) {
    throw new UserError('El enlace tiene que empezar por http:// o https://.');
  }
  return url.href;
}

function explainStatus(status) {
  if (status === 401 || status === 403) {
    return `El servidor ha rechazado el acceso (${status}). Comprueba que la suscripción siga activa.`;
  }
  if (status === 404) return 'No hay ninguna lista en ese enlace (404).';
  return `El servidor ha respondido con un error (${status}). Prueba más tarde.`;
}

function createLibrary({ dir, fetch, stallMs = STALL_MS }) {
  const file = path.join(dir, 'lista.json');
  const rawTmp = path.join(dir, 'descarga.tmp');
  const jsonTmp = path.join(dir, 'lista.tmp');

  /** Lee la lista guardada. Devuelve null si no hay ninguna que sirva. */
  async function load() {
    try {
      const saved = JSON.parse(await fsp.readFile(file, 'utf8'));
      return Array.isArray(saved.channels) && saved.channels.length ? saved : null;
    } catch {
      return null;
    }
  }

  /** Descarga la lista. La guardada solo se sustituye si la nueva es correcta. */
  async function download(input, onProgress = () => {}) {
    const url = normalizeUrl(input);
    await fsp.mkdir(dir, { recursive: true });
    const controller = new AbortController();
    let timer;
    const keepAlive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), stallMs);
    };

    try {
      keepAlive();
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new UserError(explainStatus(response.status));
      if (!response.body) throw new UserError('El servidor ha enviado una lista vacía.');

      let received = 0;
      const counter = new Transform({
        transform(chunk, _encoding, done) {
          received += chunk.length;
          keepAlive();
          onProgress(received);
          done(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(response.body),
        counter,
        fs.createWriteStream(rawTmp),
        { signal: controller.signal },
      );
      clearTimeout(timer);

      const parser = createParser();
      const lines = readline.createInterface({
        input: fs.createReadStream(rawTmp, 'utf8'),
        crlfDelay: Infinity,
      });
      for await (const line of lines) parser.push(line);
      if (!parser.channels.length) {
        throw new UserError('El enlace funciona, pero no contiene una lista M3U con canales.');
      }

      const playlist = { url, downloadedAt: Date.now(), channels: parser.channels };
      await fsp.writeFile(jsonTmp, JSON.stringify(playlist));
      await fsp.rename(jsonTmp, file);
      return playlist;
    } catch (error) {
      if (error instanceof UserError) throw error;
      if (controller.signal.aborted) {
        throw new UserError('El servidor ha dejado de responder. Prueba otra vez.');
      }
      if (['ENOSPC', 'EACCES', 'EPERM'].includes(error.code)) {
        throw new UserError('No se ha podido guardar la lista en el disco.');
      }
      throw new UserError('No se ha podido descargar la lista. Revisa el enlace y la conexión.');
    } finally {
      clearTimeout(timer);
      await fsp.rm(rawTmp, { force: true }).catch(() => {});
      await fsp.rm(jsonTmp, { force: true }).catch(() => {});
    }
  }

  return { load, download };
}

module.exports = { createLibrary, UserError };
