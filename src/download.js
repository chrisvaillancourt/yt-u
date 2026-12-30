// YouTube slows down long requests, so files are fetched in slices. Slices are kept as
// Blobs, which the browser stores outside the page's own memory.
const SLICE = 8 * 1024 * 1024;
const ATTEMPTS = 5;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchSlice(url, start, end) {
  const sliceUrl = new URL(url);
  // A query parameter rather than a Range header, which would need a CORS preflight.
  sliceUrl.searchParams.set('range', `${start}-${end}`);
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(sliceUrl, { credentials: 'omit' });
      if (response.ok) return await response.blob();
    } catch (error) {
      // Dropped connection, or iOS paused the page. Worth another go.
      if (attempt === ATTEMPTS) throw new Error('The connection dropped. Check your signal and try again.');
    }
    if (response && !response.ok && (response.status < 500 || attempt === ATTEMPTS)) {
      throw new Error(`YouTube stopped the download (HTTP ${response.status}). Try again, or pick another quality.`);
    }
    await wait(500 * 2 ** attempt);
  }
}

/** Downloads one format. `onBytes` is called with the size of each slice as it arrives. */
export async function downloadFormat(format, onBytes) {
  const total = Number(format.contentLength) || 0;
  const slices = [];
  let position = 0;
  while (!total || position < total) {
    const end = total ? Math.min(position + SLICE, total) - 1 : position + SLICE - 1;
    const slice = await fetchSlice(format.url, position, end);
    const expected = end - position + 1;
    if (total ? slice.size !== expected : slice.size > expected) {
      throw new Error('YouTube sent an incomplete file. Try again.');
    }
    if (slice.size) slices.push(slice);
    position += slice.size;
    onBytes(slice.size);
    if (!total && slice.size < expected) break;
  }
  return new Blob(slices, { type: 'video/mp4' });
}
