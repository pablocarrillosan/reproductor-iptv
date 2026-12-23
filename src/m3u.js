// Lector de listas M3U / M3U8. Recibe líneas de una en una para poder
// procesar listas muy grandes sin cargarlas enteras en memoria.

const PLAYABLE = /^(https?|rtmps?|rtsps?|rtp|udp|mms):\/\//i;

function splitExtinf(line) {
  // El nombre empieza tras la primera coma que no esté entre comillas.
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ',' && !quoted) return [line.slice(0, i), line.slice(i + 1)];
  }
  const last = line.lastIndexOf(',');
  return last < 0 ? [line, ''] : [line.slice(0, last), line.slice(last + 1)];
}

function parseAttributes(text) {
  const attributes = {};
  for (const [, key, value] of text.matchAll(/([\w-]+)="([^"]*)"/g)) {
    attributes[key.toLowerCase()] = value.trim();
  }
  return attributes;
}

function nameFromUrl(url) {
  const last = url.split(/[?#]/)[0].split('/').filter(Boolean).pop() || url;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function createParser() {
  const channels = [];
  let pending = {};

  function push(rawLine) {
    const line = rawLine.replace(/^\uFEFF/, '').trim();
    if (!line) return;

    if (/^#EXTINF:/i.test(line)) {
      const [head, name] = splitExtinf(line);
      const attributes = parseAttributes(head);
      pending = {
        ...pending,
        name: name.trim() || attributes['tvg-name'],
        logo: attributes['tvg-logo'],
        group: attributes['group-title'] || pending.group,
      };
    } else if (/^#EXTGRP:/i.test(line)) {
      pending.group = pending.group || line.slice(8).trim();
    } else if (/^#EXTVLCOPT:http-user-agent=/i.test(line)) {
      pending.userAgent = line.slice(line.indexOf('=') + 1).trim();
    } else if (/^#EXTVLCOPT:http-referrer=/i.test(line)) {
      pending.referer = line.slice(line.indexOf('=') + 1).trim();
    } else if (!line.startsWith('#')) {
      if (PLAYABLE.test(line)) channels.push(toChannel(line, pending));
      pending = {};
    }
  }

  return { push, channels };
}

function toChannel(line, info) {
  // Algunas listas añaden cabeceras al enlace: url|User-Agent=x&Referer=y
  const [url, extra] = line.split('|', 2);
  const headers = new URLSearchParams(extra || '');
  const channel = {
    name: info.name || nameFromUrl(url),
    url: url.trim(),
    group: info.group || 'Sin grupo',
  };
  const userAgent = info.userAgent || headers.get('User-Agent');
  const referer = info.referer || headers.get('Referer');
  if (info.logo && /^https?:\/\//i.test(info.logo)) channel.logo = info.logo;
  if (userAgent) channel.userAgent = userAgent;
  if (referer) channel.referer = referer;
  return channel;
}

module.exports = { createParser };
