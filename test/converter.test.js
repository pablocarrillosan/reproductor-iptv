const test = require('node:test');
const assert = require('node:assert/strict');
const { createConverter, parseProbe } = require('../src/converter');

test('entiende la descripción de una película', () => {
  const probe = parseProbe(`Input #0, matroska,webm, from 'http://x':
  Duration: 01:42:03.50, start: 0.000000, bitrate: 21000 kb/s
  Stream #0:0(eng): Video: hevc (Main 10), yuv420p10le(tv), 3840x2160 [SAR 1:1 DAR 16:9], 24 fps
  Stream #0:1(spa): Audio: eac3, 48000 Hz, 5.1(side), fltp, 640 kb/s`);
  assert.deepEqual(probe, {
    duration: 6123.5, videoCodec: 'hevc', copyVideo: true, height: 2160, audioCodec: 'eac3',
  });
});

test('solo recodifica la imagen que Chromium no admite', () => {
  const copies = (video) => parseProbe(`Stream #0:0: Video: ${video}`).copyVideo;
  assert.equal(copies('h264 (High), yuv420p, 1280x720'), true);
  assert.equal(copies('h264 (High 10), yuv420p10le, 1280x720'), false);
  assert.equal(copies('mpeg4 (Advanced Simple Profile) (XVID / 0x44495658), yuv420p, 640x360'), false);
});

test('rechaza enlaces locales y avisa si falta FFmpeg', async () => {
  const converter = createConverter({ binary: '/no/existe' });
  assert.deepEqual(await converter.open({ mode: 'movie', url: 'file:///etc/passwd' }), { error: 'protocol' });
  assert.deepEqual(await createConverter({}).open({ mode: 'live', url: 'http://x/' }), { error: 'unavailable' });
  await converter.dispose();
});
