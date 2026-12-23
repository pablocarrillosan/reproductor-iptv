const { app, BrowserWindow, ipcMain, net, session } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createConverter } = require('./converter');
const { createLibrary, UserError } = require('./library');

const PAGE = path.join(__dirname, 'renderer', 'index.html');
let window = null;
let streamHeaders = {};

function createWindow() {
  window = new BrowserWindow({
    width: 1280,
    height: 780,
    minWidth: 860,
    minHeight: 540,
    backgroundColor: '#0e1630',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.on('closed', () => { window = null; });
  window.loadFile(PAGE);
}

function setHeader(headers, name, value) {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
  }
  headers[name] = value;
}

function configureNetwork() {
  const { webRequest } = session.defaultSession;
  session.defaultSession.setUserAgent(`ReproductorIPTV/${app.getVersion()}`);

  // Algunos canales piden un User-Agent o un Referer concretos.
  webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    if (details.webContentsId && ['xhr', 'media'].includes(details.resourceType)) {
      for (const [name, value] of Object.entries(streamHeaders)) setHeader(headers, name, value);
    }
    callback({ requestHeaders: headers });
  });

  // Los servidores IPTV no suelen enviar cabeceras CORS y sin ellas el motor
  // web bloquearía el vídeo.
  webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    setHeader(headers, 'Access-Control-Allow-Origin', ['*']);
    callback({ responseHeaders: headers });
  });
}

function findFfmpeg() {
  const windows = process.platform === 'win32';
  const name = windows ? 'ffmpeg.exe' : 'ffmpeg';
  return [
    path.join(__dirname, '..', '..', 'ffmpeg', name), // Aplicación instalada
    path.join(__dirname, '..', 'vendor', 'ffmpeg', `${windows ? 'win' : 'mac'}-${process.arch}`, name),
  ].find((candidate) => fs.existsSync(candidate));
}

function findVlc() {
  const candidates = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432]
      .filter(Boolean)
      .map((root) => path.join(root, 'VideoLAN', 'VLC', 'vlc.exe'))
    : ['/Applications/VLC.app/Contents/MacOS/VLC', '/usr/bin/vlc'];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

async function openInVlc({ url, userAgent, referer }) {
  if (!/^[a-z]+:\/\//i.test(url) || /^file:/i.test(url)) throw new UserError('El enlace del canal no es válido.');
  const vlc = findVlc();
  if (!vlc) throw new UserError('VLC no está instalado. Descárgalo de videolan.org y vuelve a probar.');
  const args = [url];
  if (userAgent) args.push(`:http-user-agent=${userAgent}`);
  if (referer) args.push(`:http-referrer=${referer}`);
  await new Promise((resolve, reject) => {
    const child = spawn(vlc, args, { detached: true, stdio: 'ignore' });
    child.once('spawn', resolve);
    child.once('error', () => reject(new UserError('No se ha podido abrir VLC.')));
    child.unref();
  });
}

/** Registra una función para la interfaz y convierte los errores en texto. */
function handle(channel, action) {
  ipcMain.handle(channel, async (_event, argument) => {
    try {
      return { ok: true, value: await action(argument) };
    } catch (error) {
      if (!(error instanceof UserError)) console.error(error);
      return { ok: false, error: error instanceof UserError ? error.message : 'Ha ocurrido un error inesperado.' };
    }
  });
}

function registerActions() {
  const library = createLibrary({
    dir: path.join(app.getPath('userData'), 'lista'),
    fetch: (url, options) => net.fetch(url, options),
  });
  let downloading = false;

  handle('playlist:load', () => library.load());
  handle('playlist:download', async (url) => {
    if (downloading) throw new UserError('Ya se está descargando una lista.');
    downloading = true;
    let lastSent = 0;
    try {
      return await library.download(url, (bytes) => {
        if (Date.now() - lastSent < 150) return;
        lastSent = Date.now();
        window?.webContents.send('playlist:progress', bytes);
      });
    } finally {
      downloading = false;
    }
  });
  handle('stream:headers', ({ userAgent, referer }) => {
    streamHeaders = {};
    if (userAgent) streamHeaders['User-Agent'] = userAgent;
    if (referer) streamHeaders.Referer = referer;
  });
  handle('stream:vlc', openInVlc);

  const converter = createConverter({ binary: findFfmpeg() });
  handle('stream:convert', (source) => converter.open({
    ...source,
    userAgent: source.userAgent || session.defaultSession.getUserAgent(),
  }));
  app.on('will-quit', () => { converter.dispose(); });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    configureNetwork();
    registerActions();
    createWindow();
  });
}
