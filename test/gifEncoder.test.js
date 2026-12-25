const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');

const { outputFiles } = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/encoder.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node',
  // The packed H.264 encoder comes from an esbuild plugin (buildSync can't run
  // plugins) and is only loaded by WebAssembly MP4 exports, not tested here.
  external: ['protovid:h264-encoder'],
});
const encoder = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(encoder, encoder.exports, require);

// A decoder written from the GIF89a specification, independent of the encoder.
function decode(bytes, minCodeSize) {
  const clear = 1 << minCodeSize;
  const out = [];
  let table, size, previous, bits = 0, count = 0;
  const reset = () => {
    table = Array.from({ length: clear + 2 }, (_, code) => (code < clear ? [code] : []));
    size = minCodeSize + 1;
    previous = null;
  };
  reset();
  for (const byte of bytes) {
    bits |= byte << count;
    count += 8;
    while (count >= size) {
      const code = bits & ((1 << size) - 1);
      bits >>>= size;
      count -= size;
      if (code === clear) { reset(); continue; }
      if (code === clear + 1) return out;
      if (code > table.length || (code === table.length && !previous)) throw new Error(`Invalid code ${code}`);
      const entry = table[code] || [...previous, previous[0]];
      for (const value of entry) out.push(value);
      if (previous && table.length < 4096) {
        table.push([...previous, entry[0]]);
        if (table.length === (1 << size) && size < 12) size++;
      }
      previous = entry;
    }
  }
  throw new Error('No end code');
}

test('GIF data decodes to exactly the pixels that were encoded', () => {
  let seed = 7;
  const noise = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16;
  const patterns = { flat: () => 48, stripes: index => (index >> 4) % 64, noise: () => noise() % 64 };
  for (const [name, pixel] of Object.entries(patterns)) {
    const pixels = Array.from({ length: 160 * 90 }, (_, index) => pixel(index));
    assert.deepEqual(decode(encoder.exports.encodeGifLzw(Uint8Array.from(pixels), 6), 6), pixels, name);
  }
});
