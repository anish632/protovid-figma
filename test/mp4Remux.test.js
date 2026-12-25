const test = require('node:test');
const assert = require('node:assert/strict');
const HME = require('h264-mp4-encoder');
const { readMp4VideoTrack, remuxWithFrameRepeats, splitFinalHold } = require('../dist/mp4Remux.js');

const SIZE = 64;

async function encodeSolidFrames(colors) {
  const encoder = await HME.createH264MP4Encoder();
  Object.assign(encoder, { width: SIZE, height: SIZE, frameRate: 30, speed: 10, quantizationParameter: 22, groupOfPictures: 20 });
  encoder.outputFilename = `remux-test-${process.pid}-${Date.now()}.mp4`;
  encoder.initialize();
  for (const [r, g, b] of colors) {
    const pixels = new Uint8Array(SIZE * SIZE * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([r, g, b, 255], i);
    encoder.addFrameRgba(pixels);
  }
  encoder.finalize();
  const bytes = encoder.FS.readFile(encoder.outputFilename);
  encoder.FS.unlink(encoder.outputFilename);
  encoder.delete();
  return bytes;
}

// Total of the stts deltas and the mdhd timescale, read straight from the file.
function trackDurationSeconds(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
  let timescale = null;
  let units = null;
  const walk = (start, end) => {
    for (let offset = start; offset + 8 <= end;) {
      const size = view.getUint32(offset);
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      if (containers.has(type)) walk(offset + 8, offset + size);
      if (type === 'mdhd') timescale = view.getUint32(offset + (bytes[offset + 8] === 1 ? 28 : 20));
      if (type === 'stts') {
        units = 0;
        const entries = view.getUint32(offset + 12);
        for (let i = 0; i < entries; i++) units += view.getUint32(offset + 16 + i * 8) * view.getUint32(offset + 20 + i * 8);
      }
      offset += size;
    }
  };
  walk(0, bytes.byteLength);
  return units / timescale;
}

test('reads every encoded frame and marks the first as a keyframe', async () => {
  const track = readMp4VideoTrack(await encodeSolidFrames([[200, 0, 0], [0, 200, 0], [0, 0, 200]]));
  assert.equal(track.width, SIZE);
  assert.equal(track.height, SIZE);
  assert.match(track.codec, /^avc1\.[0-9a-f]{6}$/);
  assert.equal(track.samples.length, 3);
  assert.equal(track.samples[0].key, true);
  assert.equal(track.samples[1].key, false);
});

test('holds each frame for its own length and keeps the frames unchanged', async () => {
  const track = readMp4VideoTrack(await encodeSolidFrames([[200, 0, 0], [100, 100, 0], [0, 200, 0], [0, 200, 0]]));
  // 2 s hold, a one-frame transition step, then a 2 s hold split in two.
  const repeats = [60, 1, 60];
  assert.equal(splitFinalHold(repeats), 1);
  assert.deepEqual(repeats, [60, 1, 30, 30]);

  const output = remuxWithFrameRepeats(track, repeats, 30);
  assert.ok(Math.abs(trackDurationSeconds(output) - 121 / 30) < 0.001);
  const rewritten = readMp4VideoTrack(output);
  assert.equal(rewritten.samples.length, 4);
  rewritten.samples.forEach((sample, index) => {
    assert.deepEqual(sample.data, track.samples[index].data);
    assert.equal(sample.key, track.samples[index].key);
  });
});

test('a single still frame keeps its full length', async () => {
  const track = readMp4VideoTrack(await encodeSolidFrames([[10, 20, 30]]));
  const output = remuxWithFrameRepeats(track, [60], 30);
  assert.ok(Math.abs(trackDurationSeconds(output) - 2) < 0.001);
});

test('refuses frame lengths that would end the video early', async () => {
  const track = readMp4VideoTrack(await encodeSolidFrames([[200, 0, 0], [0, 200, 0]]));
  assert.throws(() => remuxWithFrameRepeats(track, [1, 60], 30), /ends early/);
  assert.throws(() => remuxWithFrameRepeats(track, [60], 30), /2 encoded frames/);
});

test('splitting the final hold leaves one-frame endings alone', () => {
  const single = [60, 1];
  assert.equal(splitFinalHold(single), 0);
  assert.deepEqual(single, [60, 1]);
  const odd = [9, 61];
  assert.equal(splitFinalHold(odd), 1);
  assert.deepEqual(odd, [9, 31, 30]);
});

test('rejects files that are not MP4s', () => {
  assert.throws(() => readMp4VideoTrack(new Uint8Array([0, 0, 0, 8, 102, 114, 101, 101])), /moov/);
});
