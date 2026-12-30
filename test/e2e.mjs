// Runs the real bookmark code against a mock YouTube that sends YouTube's real security headers.
// Usage: node test/e2e.mjs [chromium|webkit]. Needs a built dist/, Playwright and ffmpeg.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

const playwright = createRequire(import.meta.url)('playwright');
const browserName = process.argv[2] ?? 'chromium';
const SITE = 'https://example.github.io/yt-u/';
const NONCE = 'testnonce';
const CSP = JSON.parse(readFileSync(new URL('youtube-csp.json', import.meta.url), 'utf8'));

const dir = mkdtempSync(join(tmpdir(), 'yt-u-'));
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const ffmpeg = (...args) => run('ffmpeg', '-y', '-loglevel', 'error', ...args);
const SECONDS = 20;
const picture = ['-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=30:d=${SECONDS}`];
const sound = ['-f', 'lavfi', '-i', `sine=f=440:d=${SECONDS}`];
const fragmented = ['-movflags', '+frag_keyframe+empty_moov+default_base_moof+dash'];
// B-frames and a bitrate high enough that the video spans more than one slice.
ffmpeg(...picture, '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-b:v', '6M', '-minrate', '6M', '-maxrate', '6M', '-bufsize', '6M', '-x264-params', 'nal-hrd=cbr', '-pix_fmt', 'yuv420p', ...fragmented, join(dir, 'video.mp4'));
ffmpeg(...sound, '-c:a', 'aac', ...fragmented, join(dir, 'audio.mp4'));
ffmpeg(...picture, ...sound, '-c:v', 'libx264', '-preset', 'ultrafast', '-s', '640x360', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(dir, 'combined.mp4'));
const media = Object.fromEntries(['video', 'audio', 'combined'].map((name) => [name, readFileSync(join(dir, `${name}.mp4`))]));
assert.ok(media.video.length > 8 * 1024 * 1024, 'test video should need several slices');

const format = (name, extra) => ({ url: `https://rr1---sn-test.googlevideo.com/videoplayback?name=${name}`, contentLength: String(media[name].length), bitrate: 1, fps: 30, ...extra });
const streamingData = {
  formats: [{ ...format('combined', { mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', qualityLabel: '360p' }), contentLength: undefined }],
  adaptiveFormats: [
    format('video', { mimeType: 'video/mp4; codecs="avc1.64001f"', qualityLabel: '720p' }),
    format('audio', { mimeType: 'audio/mp4; codecs="mp4a.40.2"' }),
  ],
};
const players = {
  goodvideo01: { playabilityStatus: { status: 'OK' }, videoDetails: { title: 'A/B: "test" <b>video</b>', author: 'Someone' }, streamingData },
  privatevid1: { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'This video is private' } },
};

const browser = await playwright[browserName].launch();
let failNextSlice = false;
const playerRequests = [];

async function newPage() {
  const context = await browser.newContext({ ...playwright.devices['iPhone 15'], defaultBrowserType: undefined, acceptDownloads: true, serviceWorkers: 'block' });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.url().startsWith(SITE)) {
      const path = url.pathname.slice('/yt-u/'.length) || 'index.html';
      const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[extname(path)];
      return route.fulfill({ body: readFileSync(new URL(`../dist/${path}`, import.meta.url)), contentType, headers: { 'access-control-allow-origin': '*' } });
    }
    if (url.pathname === '/youtubei/v1/player') {
      const body = request.postDataJSON();
      playerRequests.push(body);
      return route.fulfill({ json: players[body.videoId] });
    }
    if (url.hostname.endsWith('.googlevideo.com')) {
      if (failNextSlice) { failNextSlice = false; return route.abort(); }
      const [start, end] = url.searchParams.get('range').split('-').map(Number);
      return route.fulfill({ body: media[url.searchParams.get('name')].subarray(start, end + 1), contentType: 'video/mp4', headers: { 'access-control-allow-origin': 'https://m.youtube.com' } });
    }
    if (url.hostname === 'm.youtube.com') {
      return route.fulfill({
        contentType: 'text/html',
        headers: { 'content-security-policy': CSP.map((policy) => policy.replaceAll('{nonce}', NONCE)).join(', ') },
        body: `<!doctype html><meta name="viewport" content="width=device-width"><body style="background:#fff"><h1>Mock YouTube</h1><script nonce="${NONCE}">window.ytcfg={get:k=>k==='VISITOR_DATA'?'visitor-123':undefined}</script>`,
      });
    }
    return route.abort();
  });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  page.on('pageerror', (error) => { console.error('page error:', error.message); process.exitCode = 1; });
  return page;
}

const probe = (file) => JSON.parse(run('ffprobe', '-v', 'error', '-count_packets', '-show_entries', 'stream=codec_name,nb_read_packets,duration,width,has_b_frames:format=duration', '-of', 'json', file));
async function saveFile(page, name) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download to Files' }).click()]);
  const path = join(dir, name);
  await download.saveAs(path);
  ffmpeg('-xerror', '-i', path, '-f', 'null', '-'); // decodes every frame
  return { path, suggested: download.suggestedFilename() };
}

try {
  // The site hands out the bookmark code.
  let page = await newPage();
  await page.goto(SITE);
  const code = await page.locator('#code').inputValue();
  assert.ok(decodeURI(code).includes(`${SITE}yt-u.js`));
  // evaluate() is not subject to the page's CSP, which is also how browsers treat bookmarks.
  // The eval() inside the bookmark code runs as page code and does have to satisfy it.
  const tapBookmark = () => page.evaluate(`void ${decodeURI(code.slice('javascript:'.length))}`);
  if (process.env.SHOTS) {
    await page.screenshot({ path: join(process.env.SHOTS, 'site-light.png'), fullPage: true });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: join(process.env.SHOTS, 'site-dark.png'), fullPage: true });
  }

  // On any other site it explains itself.
  const alert = page.waitForEvent('dialog');
  await tapBookmark();
  const dialog = await alert;
  assert.match(dialog.message(), /Open youtube\.com/);
  await dialog.accept();
  console.log('ok - site and wrong-page message');

  // Separate picture and sound, with one dropped connection on the way.
  page = await newPage();
  await page.goto('https://m.youtube.com/watch?v=goodvideo01');
  await tapBookmark();
  await page.getByRole('heading', { name: 'A/B: "test" <b>video</b>' }).waitFor();
  assert.deepEqual(await page.locator('.choices button').evaluateAll((all) => all.map((b) => b.firstChild.textContent)), ['720p', '360p']);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'panel-choose.png') });
  failNextSlice = true;
  await page.getByRole('button', { name: /720p/ }).click();
  await page.getByRole('link', { name: 'Download to Files' }).waitFor({ timeout: 60_000 });
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'panel-done.png') });
  const merged = await saveFile(page, 'merged.mp4');
  // WebKit on Linux replaces spaces in download names.
  assert.equal(merged.suggested.replaceAll('_', ' '), 'A B test b video b.mp4');
  const result = probe(merged.path);
  assert.deepEqual(result.streams.map((s) => s.codec_name), ['h264', 'aac']);
  assert.equal(result.streams[0].nb_read_packets, probe(join(dir, 'video.mp4')).streams[0].nb_read_packets);
  assert.ok(Math.abs(result.format.duration - SECONDS) < 0.2, `duration ${result.format.duration}`);
  assert.ok(!readFileSync(merged.path).includes('moof'), 'should be a regular, not fragmented, MP4');
  assert.equal(playerRequests.at(-1).context.client.visitorData, 'visitor-123');
  console.log('ok - merges picture and sound, survives a dropped connection');

  // Tapping the bookmark again starts over with one panel; combined files of unknown size work.
  await tapBookmark();
  await page.getByRole('button', { name: /360p/ }).click();
  const combined = await saveFile(page, 'combined-out.mp4');
  assert.ok(readFileSync(combined.path).equals(media.combined), 'combined file should be untouched');
  assert.equal(await page.locator('#yt-u-panel').count(), 1);
  console.log('ok - saves a combined file as is');

  // With a share sheet, as on iPhone, the file is handed over ready for Photos.
  await page.evaluate(() => {
    navigator.canShare = ({ files }) => files.length === 1;
    navigator.share = async ({ files }) => { window.shared = [files[0].name, files[0].type, files[0].size]; };
  });
  await tapBookmark();
  await page.getByRole('button', { name: /360p/ }).click();
  await page.getByRole('button', { name: 'Save to Photos' }).click();
  assert.deepEqual(await page.evaluate(() => window.shared), ['A B test b video b.mp4', 'video/mp4', media.combined.length]);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'panel-share.png') });
  console.log('ok - hands the file to the share sheet');

  // Home page: ask for a link. Private video: show YouTube's reason and do not retry as another client.
  page = await newPage();
  await page.goto('https://m.youtube.com/');
  await tapBookmark();
  const input = page.getByRole('textbox', { name: 'YouTube link' });
  await input.fill('https://example.com');
  await page.getByRole('button', { name: 'Find video' }).click();
  await page.getByText('That isn’t a link to a YouTube video.').waitFor();
  await input.fill('https://youtu.be/privatevid1');
  const before = playerRequests.length;
  await page.getByRole('button', { name: 'Find video' }).click();
  await page.getByText('YouTube says: This video is private').waitFor();
  assert.equal(playerRequests.length, before + 1);
  console.log('ok - link box and private video message');
} finally {
  await browser.close();
}
console.log(process.exitCode ? 'failed' : `passed in ${browserName}`);
