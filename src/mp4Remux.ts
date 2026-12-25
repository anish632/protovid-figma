// Reads the H.264 frames out of a plain (non-fragmented) MP4 and writes them
// into a new MP4 where each frame can stay on screen for a different length
// of time.
//
// Figma's plugin window has no WebCodecs, so ProtoVid encodes with a bundled
// WebAssembly encoder that only writes constant-frame-rate MP4s. Encoding a
// two-second hold at 30 fps means 60 identical frames, which takes minutes at
// 4K. Instead each still screen is encoded once and given its full duration
// here.
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';

export interface Mp4VideoSample {
  data: Uint8Array;
  key: boolean;
}

export interface Mp4VideoTrack {
  codec: string;
  width: number;
  height: number;
  /** The avcC box payload: the decoder configuration. */
  description: Uint8Array;
  samples: Mp4VideoSample[];
}

interface Box {
  type: string;
  start: number;
  contentStart: number;
  end: number;
}

const CONTAINER_BOXES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

function readBoxes(view: DataView, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(
      view.getUint8(offset + 4), view.getUint8(offset + 5), view.getUint8(offset + 6), view.getUint8(offset + 7),
    );
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) throw new Error(`Malformed MP4 box ${type}`);
    boxes.push({ type, start: offset, contentStart: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function findPath(view: DataView, start: number, end: number, path: string[]): Box | null {
  const [head, ...rest] = path;
  for (const box of readBoxes(view, start, end)) {
    if (box.type !== head) continue;
    if (!rest.length) return box;
    if (!CONTAINER_BOXES.has(box.type)) return null;
    const found = findPath(view, box.contentStart, box.end, rest);
    if (found) return found;
  }
  return null;
}

function findVideoTrack(view: DataView, moov: Box): Box {
  for (const trak of readBoxes(view, moov.contentStart, moov.end).filter(box => box.type === 'trak')) {
    const hdlr = findPath(view, trak.contentStart, trak.end, ['mdia', 'hdlr']);
    if (!hdlr) continue;
    // Full box: version/flags (4), pre_defined (4), then handler_type.
    const handler = String.fromCharCode(
      ...[0, 1, 2, 3].map(i => view.getUint8(hdlr.contentStart + 8 + i)),
    );
    if (handler === 'vide') return trak;
  }
  throw new Error('MP4 has no video track');
}

function hex2(value: number): string {
  return value.toString(16).padStart(2, '0');
}

/** True when the length-prefixed sample contains an IDR slice (NAL type 5). */
function containsIdr(sample: Uint8Array, lengthSize: number): boolean {
  let offset = 0;
  while (offset + lengthSize <= sample.length) {
    let nalLength = 0;
    for (let i = 0; i < lengthSize; i++) nalLength = (nalLength * 256) + sample[offset + i];
    offset += lengthSize;
    if (nalLength === 0 || offset + nalLength > sample.length) break;
    if ((sample[offset] & 0x1f) === 5) return true;
    offset += nalLength;
  }
  return false;
}

export function readMp4VideoTrack(bytes: Uint8Array): Mp4VideoTrack {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const moov = findPath(view, 0, bytes.byteLength, ['moov']);
  if (!moov) throw new Error('MP4 has no moov box');
  const trak = findVideoTrack(view, moov);
  const stbl = findPath(view, trak.contentStart, trak.end, ['mdia', 'minf', 'stbl']);
  if (!stbl) throw new Error('MP4 video track has no sample table');
  const table = (type: string) => readBoxes(view, stbl.contentStart, stbl.end).find(box => box.type === type) || null;

  const stsd = table('stsd');
  const stsz = table('stsz');
  const stsc = table('stsc');
  const stco = table('stco');
  const co64 = table('co64');
  if (!stsd || !stsz || !stsc || (!stco && !co64)) throw new Error('MP4 sample table is incomplete');

  // stsd: version/flags (4), entry count (4), then the first sample entry.
  const entryStart = stsd.contentStart + 8;
  const entryType = String.fromCharCode(...[4, 5, 6, 7].map(i => view.getUint8(entryStart + i)));
  if (entryType !== 'avc1' && entryType !== 'avc3') throw new Error(`Unsupported video sample entry ${entryType}`);
  const entrySize = view.getUint32(entryStart);
  // VisualSampleEntry: 8 header + 6 reserved + 2 data ref + 16 predefined, then width and height.
  const width = view.getUint16(entryStart + 32);
  const height = view.getUint16(entryStart + 34);
  const avcC = readBoxes(view, entryStart + 86, entryStart + entrySize).find(box => box.type === 'avcC');
  if (!avcC) throw new Error('MP4 video track has no avcC box');
  const description = bytes.slice(avcC.contentStart, avcC.end);
  const codec = `avc1.${hex2(description[1])}${hex2(description[2])}${hex2(description[3])}`;
  const lengthSize = (description[4] & 0x03) + 1;

  const fixedSize = view.getUint32(stsz.contentStart + 4);
  const sampleCount = view.getUint32(stsz.contentStart + 8);
  const sizes = Array.from({ length: sampleCount }, (_, i) => (
    fixedSize || view.getUint32(stsz.contentStart + 12 + i * 4)
  ));

  const chunkBox = (stco || co64)!;
  const chunkCount = view.getUint32(chunkBox.contentStart + 4);
  const chunkOffsets = Array.from({ length: chunkCount }, (_, i) => (
    stco
      ? view.getUint32(chunkBox.contentStart + 8 + i * 4)
      : Number(view.getBigUint64(chunkBox.contentStart + 8 + i * 8))
  ));

  const runCount = view.getUint32(stsc.contentStart + 4);
  const runs = Array.from({ length: runCount }, (_, i) => ({
    firstChunk: view.getUint32(stsc.contentStart + 8 + i * 12),
    samplesPerChunk: view.getUint32(stsc.contentStart + 12 + i * 12),
  }));

  const samples: Mp4VideoSample[] = [];
  let sampleIndex = 0;
  for (let chunk = 1; chunk <= chunkCount && sampleIndex < sampleCount; chunk++) {
    let run = runs[0];
    for (const candidate of runs) if (candidate.firstChunk <= chunk) run = candidate;
    let offset = chunkOffsets[chunk - 1];
    for (let i = 0; i < run.samplesPerChunk && sampleIndex < sampleCount; i++) {
      const size = sizes[sampleIndex];
      if (offset + size > bytes.byteLength) throw new Error('MP4 sample runs past the end of the file');
      const data = bytes.slice(offset, offset + size);
      samples.push({ data, key: containsIdr(data, lengthSize) });
      offset += size;
      sampleIndex++;
    }
  }
  if (samples.length !== sampleCount) throw new Error(`MP4 lists ${sampleCount} samples but ${samples.length} were found`);
  if (!samples.length || !samples[0].key) throw new Error('MP4 does not start with a keyframe');

  return { codec, width, height, description, samples };
}

/**
 * Splits the last hold across two frames of equal length. mp4-muxer gives the
 * final sample the same duration as the one before it (its sample table only
 * learns a duration from the next timestamp), so a video ending in a 60-frame
 * hold after a 1-frame transition step would end 59 frames early. Returns how
 * many extra copies of the final picture the caller must encode: 0 or 1.
 */
export function splitFinalHold(frameRepeats: number[]): number {
  const last = frameRepeats.length - 1;
  if (last < 0 || frameRepeats[last] < 2) return 0;
  const total = frameRepeats[last];
  const first = Math.ceil(total / 2);
  frameRepeats[last] = first;
  frameRepeats.push(total - first);
  return 1;
}

/**
 * Writes `track`'s frames into a new MP4. `frameRepeats[i]` says how many
 * frames at `fps` sample i stays on screen (60 for a two-second hold at 30).
 * The last two entries must differ by at most one frame: see splitFinalHold.
 */
export function remuxWithFrameRepeats(
  track: Mp4VideoTrack,
  frameRepeats: number[],
  fps: number,
): Uint8Array {
  if (frameRepeats.length !== track.samples.length) {
    throw new Error(`Got ${frameRepeats.length} durations for ${track.samples.length} encoded frames`);
  }
  const count = frameRepeats.length;
  if (count >= 2 && Math.abs(frameRepeats[count - 1] - frameRepeats[count - 2]) > 1) {
    throw new Error('The last two frames must have the same length, or the video ends early');
  }
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: track.width, height: track.height },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'strict',
  });
  const usPerFrame = 1_000_000 / fps;
  let frame = 0;
  track.samples.forEach((sample, index) => {
    const repeat = Math.max(1, Math.round(frameRepeats[index]));
    const timestamp = Math.round(frame * usPerFrame);
    const end = Math.round((frame + repeat) * usPerFrame);
    muxer.addVideoChunkRaw(
      sample.data,
      sample.key ? 'key' : 'delta',
      timestamp,
      end - timestamp,
      index === 0
        ? { decoderConfig: { codec: track.codec, codedWidth: track.width, codedHeight: track.height, description: track.description } }
        : undefined,
    );
    frame += repeat;
  });
  muxer.finalize();
  return new Uint8Array(target.buffer);
}
