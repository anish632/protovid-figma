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

// Limits from the H.264 specification, table A-1, in 16x16 macroblocks.
const LEVELS = { '1e': [1620, 40500], '1f': [3600, 108000], '28': [8192, 245760], '33': [36864, 983040] };

function supports({ codec, width, height, framerate }) {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const [maxBlocks, maxBlocksPerSecond] = LEVELS[codec.slice(-2).toLowerCase()];
  return blocks <= maxBlocks && blocks * framerate <= maxBlocksPerSecond;
}

function loadEncoder(accepts = supports) {
  const module = { exports: {} };
  const VideoEncoder = { isConfigSupported: async config => ({ supported: accepts(config) }) };
  new Function('module', 'exports', 'require', 'VideoEncoder', outputFiles[0].text)(module, module.exports, require, VideoEncoder);
  return module.exports;
}

test('every resolution on offer has an H.264 level that allows it', async () => {
  const { pickSupportedH264Config } = loadEncoder();
  const level = async (width, height) => (await pickSupportedH264Config(width, height)).codec.slice(-2);
  assert.equal(await level(1280, 720), '1f');
  assert.equal(await level(1920, 1080), '28');
  assert.equal(await level(3840, 2160), '33');
  assert.equal(await level(998, 2160), '33', 'a phone screen at 4K height');
});

test('4K still encodes without High profile support', async () => {
  const { pickSupportedH264Config } = loadEncoder(config => supports(config) && !config.codec.startsWith('avc1.64'));
  assert.equal((await pickSupportedH264Config(3840, 2160)).codec, 'avc1.4d4033');
});
