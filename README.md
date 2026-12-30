# yt-u

A GitHub Pages site that saves YouTube videos to an iPhone for offline viewing. Everything runs in Safari; there is no server.

**Site:** https://chrisvaillancourt.github.io/yt-u/

## How it works

A page on `github.io` can't download from YouTube by itself: YouTube only lets its own pages read its video data, and browsers enforce that. So the site gives you a bookmark instead. Tapping it on a YouTube page:

1. loads `yt-u.js` from this site into that page,
2. asks YouTube's player API for the video's formats, without your account's cookies,
3. downloads the H.264 picture and AAC sound directly from YouTube,
4. joins them into one MP4 on the phone, without re-encoding, using [Mediabunny](https://mediabunny.dev),
5. opens the share sheet so you can save it to Photos or Files.

The bookmark always loads the latest published script, so fixes don't need a new bookmark. It also means that whoever can push to `main` can run code on YouTube pages where the bookmark is used, so keep write access tight.

## Publishing

In the repository's **Settings → Pages**, set **Source** to **GitHub Actions** once. After that, every push to `main` is tested and published.

## Development

```sh
npm ci
npm test            # unit tests
npm run build       # writes dist/
npm run test:e2e    # needs ffmpeg and Playwright; add `-- webkit` for Safari's engine
```

The end-to-end test uses a mock YouTube, so it can pass while the real one has changed.

## When it stops working

YouTube changes its private API every few months. The fix is nearly always in `CLIENTS` at the top of [`src/youtube.js`](src/youtube.js). Compare it with `INNERTUBE_CLIENTS` and `_DEFAULT_CLIENTS` in [yt-dlp](https://github.com/yt-dlp/yt-dlp/tree/master/yt_dlp/extractor/youtube), and use clients that need neither a PO token nor a JavaScript player.

## Limits

- Up to 1080p. Higher resolutions aren't available in a format Photos accepts on every iPhone.
- Live, private, age-restricted, members-only and DRM-protected videos aren't supported.
- YouTube's terms don't allow downloading without permission. Save only what you have the right to keep.
