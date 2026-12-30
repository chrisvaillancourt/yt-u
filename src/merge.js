import {
  BlobSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  StreamTarget,
} from 'mediabunny';

/** Collects positioned writes into a Blob, so the merged file never has to fit in memory at once. */
export class BlobWriter {
  parts = [];
  size = 0;

  write(position, data) {
    if (position > this.size) throw new Error('Gap in output file');
    const overlap = Math.min(data.byteLength, this.size - position);
    if (overlap) this.#overwrite(position, data.subarray(0, overlap));
    if (overlap < data.byteLength) {
      this.parts.push(new Blob([data.subarray(overlap)]));
      this.size += data.byteLength - overlap;
    }
  }

  #overwrite(position, data) {
    const end = position + data.byteLength;
    const next = [];
    let offset = 0;
    let written = false;
    for (const part of this.parts) {
      const partEnd = offset + part.size;
      if (partEnd <= position || offset >= end) {
        next.push(part);
      } else {
        if (offset < position) next.push(part.slice(0, position - offset));
        if (!written) next.push(new Blob([data]));
        written = true;
        if (partEnd > end) next.push(part.slice(end - offset));
      }
      offset = partEnd;
    }
    this.parts = next;
  }

  toBlob(type) {
    return new Blob(this.parts, { type });
  }
}

/** Combines a video-only and an audio-only MP4 into one regular MP4 without re-encoding. */
export async function merge(videoBlob, audioBlob) {
  const videoInput = new Input({ source: new BlobSource(videoBlob), formats: [MP4] });
  const audioInput = new Input({ source: new BlobSource(audioBlob), formats: [MP4] });
  try {
    const videoTrack = await videoInput.getPrimaryVideoTrack();
    const audioTrack = await audioInput.getPrimaryAudioTrack();
    if (!videoTrack || !audioTrack) throw new Error('YouTube sent a file without video or sound.');

    const writer = new BlobWriter();
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(
        new WritableStream({ write: ({ position, data }) => writer.write(position, data) }),
        { chunked: true },
      ),
    });
    const videoSource = new EncodedVideoPacketSource('avc');
    const audioSource = new EncodedAudioPacketSource('aac');
    output.addVideoTrack(videoSource);
    output.addAudioTrack(audioSource);
    await output.start();

    // Always advance the track that is behind, so neither piles up in memory waiting for the other.
    const lanes = await Promise.all(
      [[videoTrack, videoSource], [audioTrack, audioSource]].map(async ([track, source]) => {
        const packets = new EncodedPacketSink(track).packets();
        const meta = { decoderConfig: await track.getDecoderConfig() };
        return { packets, source, meta, next: (await packets.next()).value };
      }),
    );
    while (lanes.some((lane) => lane.next)) {
      const lane = lanes
        .filter((candidate) => candidate.next)
        .reduce((a, b) => (b.next.timestamp < a.next.timestamp ? b : a));
      await lane.source.add(lane.next, lane.meta);
      lane.next = (await lane.packets.next()).value;
      if (!lane.next) lane.source.close();
    }
    await output.finalize();
    return writer.toBlob('video/mp4');
  } finally {
    videoInput.dispose();
    audioInput.dispose();
  }
}
