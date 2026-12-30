import css from './panel.css';
import { downloadFormat } from './download.js';
import { merge } from './merge.js';
import { loadVideo, parseVideoId } from './youtube.js';

const HOST_ID = 'yt-u-panel';

// YouTube enforces Trusted Types, so the panel is built from nodes, never from HTML strings.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

export function fileName(title) {
  const clean = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return `${[...clean].slice(0, 80).join('').trim() || 'video'}.mp4`;
}

class Panel {
  busy = false;
  objectUrl = null;

  constructor() {
    this.host = el('div', { id: HOST_ID });
    this.heading = el('h2');
    this.body = el('div');
    const root = this.host.attachShadow({ mode: 'open' });
    const sheet = el(
      'section',
      { className: 'sheet' },
      el('header', {}, this.heading, el('button', { className: 'close', type: 'button', textContent: 'Close', onclick: () => this.close() })),
      this.body,
    );
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', 'Save video');
    root.append(el('style', { textContent: css }), sheet);
    // Keep YouTube's keyboard shortcuts from firing while someone types in the panel.
    for (const type of ['keydown', 'keyup', 'keypress']) this.host.addEventListener(type, (e) => e.stopPropagation());
    document.documentElement.append(this.host);
  }

  show(heading, ...content) {
    this.heading.textContent = heading;
    this.body.replaceChildren(...content);
  }

  close() {
    if (this.busy && !confirm('Stop this download?')) return;
    this.closed = true;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.host.remove();
    if (window.__ytu === this) delete window.__ytu;
  }

  /** Runs a step and shows its error, with a way to retry, if it fails. */
  async attempt(step, retry) {
    try {
      await step();
    } catch (error) {
      if (this.closed) return;
      console.error('[yt-u]', error);
      const message = el('p', { className: 'error', textContent: error.message || String(error) });
      message.setAttribute('role', 'alert');
      this.show('Couldn’t save this video', message, el('button', { className: 'primary', type: 'button', textContent: 'Try again', onclick: retry }));
    }
  }

  askForLink() {
    const input = el('input', { type: 'url', placeholder: 'https://youtu.be/…', autocomplete: 'off' });
    input.setAttribute('aria-label', 'YouTube link');
    const hint = el('p', { textContent: 'Paste a link, or open a video and tap the bookmark again.' });
    const form = el('form', { noValidate: true }, hint, input, el('button', { className: 'primary', type: 'submit', textContent: 'Find video' }));
    form.onsubmit = (event) => {
      event.preventDefault();
      const id = parseVideoId(input.value);
      if (id) return void this.open(id);
      hint.className = 'error';
      hint.textContent = 'That isn’t a link to a YouTube video.';
      input.focus();
    };
    this.show('Save a video', form);
  }

  open(videoId) {
    this.show('Looking up video…');
    return this.attempt(
      async () => {
        const video = await loadVideo(videoId);
        if (!this.closed) this.choose(video, videoId);
      },
      () => this.open(videoId),
    );
  }

  choose(video, videoId) {
    const list = el('ul', { className: 'choices' });
    for (const quality of video.qualities) {
      list.append(
        el('li', {}, el(
          'button',
          { type: 'button', onclick: () => this.save(video, quality, videoId) },
          quality.label,
          el('span', { textContent: quality.bytes ? formatBytes(quality.bytes) : '' }),
        )),
      );
    }
    this.show(video.title, el('p', { textContent: video.author }), list);
  }

  async save(video, quality, videoId) {
    this.busy = true;
    // iOS pauses pages when the screen locks. Not every version supports this; carry on without it.
    const lock = await navigator.wakeLock?.request('screen').catch(() => null);
    await this.attempt(
      async () => {
        const status = el('p', { textContent: 'Starting…' });
        const bar = el('progress', { max: quality.bytes || 1 });
        bar.setAttribute('aria-label', 'Download progress');
        this.show(video.title, bar, status, el('p', { textContent: 'Keep Safari open and on this page until it finishes.' }));

        let received = 0;
        const onBytes = (bytes) => {
          if (this.closed) throw new Error('Stopped');
          received += bytes;
          if (quality.bytes) bar.value = received;
          status.textContent = `${formatBytes(received)}${quality.bytes ? ` of ${formatBytes(quality.bytes)}` : ''}`;
        };
        let blob = await downloadFormat(quality.video, onBytes);
        if (quality.audio) {
          const audio = await downloadFormat(quality.audio, onBytes);
          bar.removeAttribute('value');
          status.textContent = 'Joining picture and sound…';
          blob = await merge(blob, audio);
        }
        if (!this.closed) this.finish(video, blob);
      },
      // Media links expire, so look the video up again rather than reusing them.
      () => this.open(videoId),
    );
    this.busy = false;
    lock?.release().catch(() => {});
  }

  finish(video, blob) {
    const file = new File([blob], fileName(video.title), { type: 'video/mp4' });
    this.objectUrl = URL.createObjectURL(file);
    const link = el('a', { className: 'button', href: this.objectUrl, download: file.name, textContent: 'Download to Files' });
    const content = [el('p', { textContent: `Ready, ${formatBytes(file.size)}.` })];
    if (navigator.canShare?.({ files: [file] })) {
      const note = el('p', { textContent: 'Choose Save Video to put it in Photos.' });
      const share = el('button', { className: 'primary', type: 'button', textContent: 'Save to Photos' });
      share.onclick = async () => {
        try {
          await navigator.share({ files: [file] });
        } catch (error) {
          if (error.name === 'AbortError') return; // closed the share sheet
          note.className = 'error';
          note.textContent = 'The share sheet didn’t open. Use Download to Files instead.';
        }
      };
      content.push(note, share);
    }
    this.show(video.title, ...content, link);
  }
}

export function start() {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) {
    alert('Open youtube.com in Safari first, then tap this bookmark.');
    return;
  }
  if (window.__ytu?.busy) return; // a second tap must not lose a running download
  window.__ytu?.close();
  const panel = (window.__ytu = new Panel());
  const videoId = parseVideoId(location.href);
  if (videoId) panel.open(videoId);
  else panel.askForLink();
}
