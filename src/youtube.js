// Everything that knows about YouTube's private player API lives here.
// This is the part that breaks when YouTube changes something; see README.

// Clients that return direct, unsigned media URLs. Tried in order. Values follow
// INNERTUBE_CLIENTS in yt-dlp (yt_dlp/extractor/youtube/_base.py).
export const CLIENTS = [
  {
    id: 101,
    context: {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    },
  },
  {
    // Covers "made for kids" videos, which the first client refuses.
    id: 92,
    context: {
      clientName: 'IOS_PRODUCER',
      clientVersion: '0.147.945',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      userAgent:
        'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    },
  },
];

const ID = /^[\w-]{11}$/;

/** Accepts a bare video ID or any common YouTube URL. Returns null if there is no video in it. */
export function parseVideoId(input) {
  const text = String(input ?? '').trim();
  if (ID.test(text)) return text;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  let id = null;
  if (host === 'youtu.be') {
    id = url.pathname.split('/')[1];
  } else if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) {
    id =
      url.searchParams.get('v') ??
      url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1];
  }
  return ID.test(id ?? '') ? id : null;
}

const isMp4 = (f, codec) =>
  Boolean(f.url) && !f.drmFamilies && f.mimeType?.startsWith('video/mp4') && f.mimeType.includes(codec);

const size = (f) => Number(f.contentLength) || 0;

/** "720p60" -> 720. Labels are used because height is the long side for vertical video. */
const resolution = (f) => parseInt(f.qualityLabel, 10) || Math.min(f.width ?? 0, f.height ?? 0);

/**
 * Turns a player response into a list of choices, best first. Only H.264 + AAC is offered,
 * because that is what Photos on every iPhone accepts.
 */
export function pickQualities(response) {
  const { formats = [], adaptiveFormats = [] } = response.streamingData ?? {};
  const choices = new Map();

  const audio = adaptiveFormats
    .filter((f) => f.url && !f.drmFamilies && !f.isDrc && f.mimeType?.startsWith('audio/mp4') && f.mimeType.includes('mp4a'))
    .filter((f) => !f.audioTrack || f.audioTrack.audioIsDefault)
    .sort((a, b) => b.bitrate - a.bitrate)[0];

  const offer = (choice) => {
    const current = choices.get(choice.resolution);
    if (!current || choice.rank > current.rank) choices.set(choice.resolution, choice);
  };

  if (audio) {
    for (const video of adaptiveFormats.filter((f) => isMp4(f, 'avc1'))) {
      offer({
        resolution: resolution(video),
        label: video.qualityLabel ?? `${resolution(video)}p`,
        bytes: size(video) && size(audio) ? size(video) + size(audio) : 0,
        rank: (video.fps ?? 0) * 1e9 + (video.bitrate ?? 0),
        video,
        audio,
      });
    }
  }
  // Files that already contain sound need no merging, so they win at their resolution.
  for (const video of formats.filter((f) => isMp4(f, 'avc1') && f.mimeType.includes('mp4a'))) {
    offer({
      resolution: resolution(video),
      label: video.qualityLabel ?? `${resolution(video)}p`,
      bytes: size(video),
      rank: Infinity,
      video,
      audio: null,
    });
  }
  return [...choices.values()].sort((a, b) => b.resolution - a.resolution);
}

/** The visitor ID YouTube already gave this page. */
function visitorData() {
  const fromConfig = window.ytcfg?.get?.('VISITOR_DATA');
  if (fromConfig) return fromConfig;
  for (const script of document.scripts) {
    const match = script.textContent.match(/"(?:VISITOR_DATA|visitorData)":"([^"]+)"/);
    if (match) return JSON.parse(`"${match[1]}"`);
  }
  return undefined;
}

async function requestPlayer(client, videoId) {
  const visitor = visitorData();
  const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    credentials: 'omit', // never tie the download to the signed-in account
    headers: {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': String(client.id),
      'X-YouTube-Client-Version': client.context.clientVersion,
      'User-Agent': client.context.userAgent,
      ...(visitor && { 'X-Goog-Visitor-Id': visitor }),
    },
    body: JSON.stringify({
      context: { client: { hl: 'en', ...client.context, visitorData: visitor } },
      videoId,
      playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } },
    }),
  });
  if (!response.ok) throw new Error(`YouTube refused the request (HTTP ${response.status}).`);
  return response.json();
}

/** Returns { title, author, qualities } or throws an Error with a message fit to show. */
export async function loadVideo(videoId) {
  let failure;
  for (const client of CLIENTS) {
    let response;
    try {
      response = await requestPlayer(client, videoId);
    } catch (error) {
      failure ??= error;
      continue;
    }
    if (response.videoDetails?.isLive) {
      throw new Error('This is a live stream. It can be saved once the stream has ended.');
    }
    const qualities = pickQualities(response);
    if (qualities.length) {
      const { title = videoId, author = '' } = response.videoDetails ?? {};
      return { title, author, qualities };
    }
    const { status, reason } = response.playabilityStatus ?? {};
    // Private, age-restricted or flagged by YouTube's bot check. Respect that instead of retrying.
    if (status === 'LOGIN_REQUIRED') throw new Error(`YouTube says: ${reason ?? 'sign in required'}`);
    failure ??= new Error(
      status && status !== 'OK'
        ? `YouTube says: ${reason ?? status}`
        : 'YouTube returned no downloadable format for this video.',
    );
  }
  throw failure;
}
