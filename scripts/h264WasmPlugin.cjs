// esbuild plugin: provides `protovid:h264-encoder`, the browser build of
// h264-mp4-encoder (MIT) as two gzipped, base64 strings, unpacked by
// src/wasmH264.ts only when an MP4 export needs it.
//
// Why packed: Chrome will not load a data: frame bigger than 2 MB, and
// Figma's plugin window may be one. The unpacked encoder is 1.7 MB (944 KB of
// it base64 wasm), which took dist/ui.html to 2.7 MB. Packed, it adds about
// 0.5 MB. build.js fails the build if ui.html gets too large again.
//
// The package's browser file is a webpack bundle that assigns `var HME = ...`
// and starts the Emscripten module as soon as it runs, with no options. The
// patch below passes the unpacked wasm in as `wasmBinary`, so the module never
// decodes the (now removed) embedded copy.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const WASM_URI = /data:application\/octet-stream;base64,[A-Za-z0-9+/=]+/;
const MODULE_START = 'const E=Q.n(g)()()';

function pack(source) {
  const wasm = source.match(WASM_URI);
  if (!wasm) throw new Error('h264-mp4-encoder: embedded wasm not found; check the package version');
  const starts = source.split(MODULE_START).length - 1;
  if (starts !== 1) throw new Error(`h264-mp4-encoder: expected one module start, found ${starts}; check the package version`);
  const glue = source
    .replace(WASM_URI, 'data:application/octet-stream;base64,')
    .replace(MODULE_START, 'const E=Q.n(g)()({wasmBinary:__protovidWasm})')
    + '\n;module.exports = HME;\n';
  const wasmBytes = Buffer.from(wasm[0].slice(wasm[0].indexOf(',') + 1), 'base64');
  const gzip = data => zlib.gzipSync(data, { level: 9 }).toString('base64');
  return { glue: gzip(Buffer.from(glue, 'utf8')), wasm: gzip(wasmBytes) };
}

module.exports = {
  name: 'protovid-h264-encoder',
  setup(build) {
    build.onResolve({ filter: /^protovid:h264-encoder$/ }, () => ({ path: 'h264-encoder', namespace: 'protovid-h264' }));
    build.onLoad({ filter: /.*/, namespace: 'protovid-h264' }, async () => {
      const file = require.resolve('h264-mp4-encoder/embuild/dist/h264-mp4-encoder.web.js', { paths: [path.resolve(__dirname, '..')] });
      const packed = pack(await fs.promises.readFile(file, 'utf8'));
      // MIT asks for the notice in every copy; the packed code has none.
      const license = (await fs.promises.readFile(path.join(path.dirname(file), '../../LICENSE.md'), 'utf8')).replace(/\*\//g, '* /');
      return {
        contents: `/*! h264-mp4-encoder 1.0.12 (bundled, gzipped)\n${license}*/\nexport const glueGzipBase64 = ${JSON.stringify(packed.glue)};\nexport const wasmGzipBase64 = ${JSON.stringify(packed.wasm)};\n`,
        loader: 'js',
        watchFiles: [file],
      };
    });
  },
};
