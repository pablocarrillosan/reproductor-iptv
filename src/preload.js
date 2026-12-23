const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, argument) {
  const result = await ipcRenderer.invoke(channel, argument);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

contextBridge.exposeInMainWorld('iptv', {
  loadPlaylist: () => call('playlist:load'),
  downloadPlaylist: (url) => call('playlist:download', url),
  onProgress: (listener) => {
    ipcRenderer.on('playlist:progress', (_event, bytes) => listener(bytes));
  },
  setStreamHeaders: (channel) => call('stream:headers', channel),
  convert: (source) => call('stream:convert', source),
  openInVlc: (channel) => call('stream:vlc', channel),
});
