import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookmarklet } from '../src/bookmarklet.js';
import { BlobWriter } from '../src/merge.js';
import { parseVideoId, pickQualities } from '../src/youtube.js';

test('parseVideoId reads every common link shape', () => {
  const id = 'jNQXAC9IVRw';
  for (const input of [
    id,
    ` https://www.youtube.com/watch?v=${id}&t=3s `,
    `https://m.youtube.com/watch?list=PL1&v=${id}`,
    `https://youtu.be/${id}?si=abc`,
    `youtu.be/${id}`,
    `https://www.youtube.com/shorts/${id}`,
    `https://youtube.com/live/${id}?feature=share`,
    `https://www.youtube-nocookie.com/embed/${id}`,
  ]) assert.equal(parseVideoId(input), id, input);
});

test('parseVideoId rejects everything else', () => {
  for (const input of ['', null, 'hello', 'https://www.youtube.com/', 'https://example.com/watch?v=jNQXAC9IVRw', 'https://notyoutube.com/watch?v=jNQXAC9IVRw', 'https://youtu.be/short'])
    assert.equal(parseVideoId(input), null, String(input));
});

const video = (label, extra = {}) => ({
  url: 'https://x/v', mimeType: 'video/mp4; codecs="avc1.64001f"', qualityLabel: label, contentLength: '1000', bitrate: 1, fps: 30, ...extra,
});
const audio = (extra = {}) => ({ url: 'https://x/a', mimeType: 'audio/mp4; codecs="mp4a.40.2"', contentLength: '100', bitrate: 128, ...extra });

test('pickQualities offers only formats an iPhone can save', () => {
  const picked = pickQualities({ streamingData: {
    formats: [video('360p', { mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', id: 'combined' })],
    adaptiveFormats: [
      video('360p'), video('720p'), video('720p60', { fps: 60 }), video('1080p'),
      video('1440p', { url: undefined }),
      video('2160p', { mimeType: 'video/webm; codecs="vp9"' }),
      video('2160p', { mimeType: 'video/mp4; codecs="av01.0.12M.08"' }),
      video('480p', { drmFamilies: ['FAIRPLAY'] }),
      audio(),
    ],
  } });
  assert.deepEqual(picked.map((q) => q.label), ['1080p', '720p60', '360p']);
  assert.equal(picked[0].bytes, 1100);
  assert.equal(picked[2].video.id, 'combined');
  assert.equal(picked[2].audio, null);
});

test('pickQualities uses the original audio track, not a dub or compressed one', () => {
  const [picked] = pickQualities({ streamingData: { adaptiveFormats: [
    video('720p'),
    audio({ bitrate: 300, audioTrack: { audioIsDefault: false } }),
    audio({ bitrate: 200, isDrc: true, audioTrack: { audioIsDefault: true } }),
    audio({ bitrate: 100, audioTrack: { audioIsDefault: true } }),
  ] } });
  assert.equal(picked.audio.bitrate, 100);
});

test('pickQualities copes with no streaming data or no sound', () => {
  assert.deepEqual(pickQualities({}), []);
  assert.deepEqual(pickQualities({ streamingData: { adaptiveFormats: [video('720p')] } }), []);
});

test('BlobWriter applies overlapping writes like a file would', async () => {
  const writer = new BlobWriter();
  const expected = new Uint8Array(60);
  const write = (position, length, value) => {
    const data = new Uint8Array(length).fill(value);
    writer.write(position, data);
    expected.set(data, position);
  };
  write(0, 20, 1); write(20, 20, 2);
  write(5, 3, 3);    // inside one part
  write(15, 10, 4);  // across two parts
  write(35, 25, 5);  // overlaps the end and extends it
  write(0, 60, 6); write(0, 1, 7);
  assert.deepEqual(new Uint8Array(await writer.toBlob('video/mp4').arrayBuffer()), expected);
  assert.throws(() => writer.write(61, new Uint8Array(1)), /Gap/);
});

test('bookmarklet survives URL encoding', () => {
  const code = bookmarklet('https://user.github.io/yt-u/yt-u.js');
  assert.match(code, /^javascript:[^\s"<>#]+$/);
  assert.doesNotThrow(() => new Function(decodeURI(code.slice('javascript:'.length))));
});
