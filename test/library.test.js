const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createParser } = require('../src/m3u');
const { createLibrary } = require('../src/library');

const LIST = `\uFEFF#EXTM3U
#EXTINF:-1 tvg-logo="http://x/l.png" group-title="Cine, Series",Canal 1, HD\r
http://x/1.ts
#EXTINF:-1,Canal 2
#EXTGRP:Deportes
#EXTVLCOPT:http-user-agent=Agente
http://x/2.m3u8|Referer=http://r/
http://x/pelicula%20uno.mp4
no-es-un-enlace
`;

function parse(text) {
  const parser = createParser();
  text.split('\n').forEach(parser.push);
  return parser.channels;
}

async function setup(t, options = {}) {
  const state = { hits: 0, status: 200, body: LIST, hang: false };
  const server = http.createServer((_request, response) => {
    state.hits++;
    response.writeHead(state.status);
    if (state.hang) response.write('#EXTM3U\n');
    else response.end(state.body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-'));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    state,
    dir,
    url: `http://127.0.0.1:${server.address().port}/lista`,
    open: () => createLibrary({ dir, fetch, ...options }),
  };
}

test('lee nombres, grupos, logos y cabeceras', () => {
  assert.deepEqual(parse(LIST), [
    { name: 'Canal 1, HD', url: 'http://x/1.ts', group: 'Cine, Series', logo: 'http://x/l.png' },
    { name: 'Canal 2', url: 'http://x/2.m3u8', group: 'Deportes', userAgent: 'Agente', referer: 'http://r/' },
    { name: 'pelicula uno.mp4', url: 'http://x/pelicula%20uno.mp4', group: 'Sin grupo' },
  ]);
});

test('tras la primera descarga se abre desde el disco sin usar la red', async (t) => {
  const { state, url, open } = await setup(t);
  assert.equal(await open().load(), null);
  await open().download(url);
  assert.equal(state.hits, 1);

  const saved = await open().load();
  assert.equal(saved.url, url);
  assert.equal(saved.channels.length, 3);
  assert.equal(state.hits, 1);
});

test('si una actualización falla se conserva la lista anterior', async (t) => {
  const { state, dir, url, open } = await setup(t);
  await open().download(url);

  state.status = 403;
  await assert.rejects(open().download(url), /403/);
  state.status = 200;
  state.body = '<html>error</html>';
  await assert.rejects(open().download(url), /no contiene una lista/);

  assert.equal((await open().load()).channels.length, 3);
  assert.deepEqual(fs.readdirSync(dir), ['lista.json']);
});

test('avisa si el servidor se queda colgado', async (t) => {
  const { state, url, open } = await setup(t, { stallMs: 200 });
  state.hang = true;
  await assert.rejects(open().download(url), /dejado de responder/);
});

test('rechaza enlaces que no son http', async (t) => {
  const { open } = await setup(t);
  await assert.rejects(open().download('file:///etc/passwd'), /http/);
  await assert.rejects(open().download('hola'), /no es válido/);
});

test('una lista guardada dañada no impide abrir', async (t) => {
  const { dir, open } = await setup(t);
  fs.writeFileSync(path.join(dir, 'lista.json'), '{"channels":[');
  assert.equal(await open().load(), null);
});
