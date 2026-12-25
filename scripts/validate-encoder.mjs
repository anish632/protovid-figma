// Exports MP4s the way they are made inside Figma, then decodes and checks them.
//
// Figma's plugin window is a data: URL frame with an opaque origin, so it is
// not a secure context and has no WebCodecs (`VideoEncoder` is undefined). From
// v1.3.16 to v1.3.31 that sent almost every MP4 to the 720p server route with
// no transitions, including the 1080p and 4K exports people paid for, and no
// test noticed because every test ran in a secure page that had WebCodecs.
//
// This script runs src/encoder.ts in a data: frame in headless Chrome, checks
// that it really lacks VideoEncoder, exports 1080p and 4K MP4s, and then
// decodes them in a secure page: size, duration, a still frame and a
// mid-dissolve frame must all be right, and the file must not have come from
// the server. Part of `npm test`; SKIP_ENCODER_VALIDATION=1 skips it, and
// PROTOVID_ENCODER_OUTPUT_DIR=<folder> keeps the MP4s for a closer look.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const h264WasmPlugin = require('./h264WasmPlugin.cjs');
const TIMEOUT_MS = 90_000;

if (process.env.SKIP_ENCODER_VALIDATION === '1') {
  console.log('Encoder validation skipped.');
  process.exit(0);
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].map(name => {
      const found = spawnSync('which', [name], { encoding: 'utf8' });
      return found.status === 0 ? found.stdout.trim() : null;
    }),
  ];
  return candidates.find(candidate => candidate && fs.existsSync(candidate)) || null;
}

const chromePath = findChrome();
if (!chromePath) {
  console.error('Encoder validation needs Chrome or Chromium. Set CHROME_PATH, or SKIP_ENCODER_VALIDATION=1 to skip.');
  process.exit(1);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'protovid-encoder-'));
await esbuild.build({
  stdin: {
    contents: "import { encodeVideo, isWebMExportAvailable } from './src/encoder';\nwindow.ProtoVidEncoder = { encodeVideo, isWebMExportAvailable };\n",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  tsconfig: path.join(root, 'tsconfig.json'),
  plugins: [h264WasmPlugin],
  outfile: path.join(workDir, 'encoder.js'),
  logLevel: 'warning',
});

// Runs inside the data: frame. Draws two screens, exports them with a 0.3 s
// dissolve, and posts the MP4 and what the frame could do to the parent.
const framePage = (origin, width, height) => `<!doctype html><meta charset="utf-8"><body><script src="${origin}/encoder.js"></script><script>
(async () => {
  const report = { isSecureContext: window.isSecureContext, hadVideoEncoder: typeof VideoEncoder !== 'undefined', origin: String(window.origin) };
  try {
    // Mirror Figma even if this Chrome exposes WebCodecs to data: frames.
    if (report.hadVideoEncoder) { delete window.VideoEncoder; window.VideoEncoder = undefined; }
    // Never let a broken build upload test frames to the real server route.
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = String(input && input.url || input);
      if (url.startsWith('blob:') || url.startsWith('data:') || url.startsWith('${origin}/')) return realFetch(input, init);
      report.blockedRequests = (report.blockedRequests || []).concat(url.split('?')[0]);
      return Promise.reject(new TypeError('Blocked by encoder validation: ' + url));
    };
    report.webmAvailable = ProtoVidEncoder.isWebMExportAvailable();
    const screen = async (background, label) => {
      const canvas = document.createElement('canvas');
      canvas.width = ${width}; canvas.height = ${height};
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffffff'; ctx.fillRect(canvas.width * 0.1, canvas.height * 0.1, canvas.width * 0.3, canvas.height * 0.2);
      ctx.fillStyle = '#111111'; ctx.font = (canvas.height / 12) + 'px sans-serif'; ctx.fillText(label, canvas.width * 0.12, canvas.height * 0.25);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      return new Uint8Array(await blob.arrayBuffer());
    };
    const frame = (imageData, transitionIn) => ({ imageData, width: ${width}, height: ${height}, exportScale: 1, layers: [], transitionIn });
    const frames = [
      frame(await screen('rgb(20, 60, 200)', 'Home'), null),
      frame(await screen('rgb(230, 120, 20)', 'Checkout'), { type: 'DISSOLVE', duration: 0.3, easing: 'LINEAR' }),
    ];
    const started = performance.now();
    const result = await ProtoVidEncoder.encodeVideo(frames, { format: 'mp4' }, () => {}, true, { resolution: 'test' }, {});
    report.encodeMs = Math.round(performance.now() - started);
    report.encoder = result.encoder;
    report.encoderFallbackReason = result.encoderFallbackReason;
    report.deliveryProfile = result.deliveryProfile;
    report.width = result.width; report.height = result.height;
    const bytes = new Uint8Array(await (await fetch(result.url)).arrayBuffer());
    let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    report.mp4Base64 = btoa(binary);
  } catch (error) {
    report.error = String(error && error.message || error).slice(0, 400);
  }
  parent.postMessage({ protovidEncoderReport: report }, '*');
})();
</script>`;

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  if (pathname === '/encoder.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript' });
    fs.createReadStream(path.join(workDir, 'encoder.js')).pipe(response);
  } else if (pathname === '/host.html') {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>host</title><body></body>');
  } else {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const profileDir = path.join(workDir, 'chrome-profile');
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });

async function devToolsPort() {
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 100; attempt++) {
    if (chrome.exitCode !== null) throw new Error(`Chrome exited early (code ${chrome.exitCode})`);
    if (fs.existsSync(portFile)) {
      const port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
      if (port) return port;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Chrome did not open a DevTools port');
}

class Cdp {
  constructor(url) { this.socket = new WebSocket(url); this.nextId = 1; this.pending = new Map(); }
  async connect() {
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const pending = message.id && this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
}

// Decodes the MP4 in the secure host page and samples pixels at given times.
const sampleVideo = (base64, times) => `(async () => {
  const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), c => c.charCodeAt(0));
  const video = document.createElement('video');
  video.muted = true; video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
  await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error('Chrome could not decode the MP4')); });
  const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const samples = [];
  for (const time of ${JSON.stringify(times)}) {
    await new Promise(resolve => { video.onseeked = resolve; video.currentTime = time; });
    ctx.drawImage(video, 0, 0);
    // A point on the screen background, away from the white card and the label.
    const [r, g, b] = ctx.getImageData(Math.round(canvas.width * 0.8), Math.round(canvas.height * 0.8), 1, 1).data;
    samples.push({ time, rgb: [r, g, b] });
  }
  return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, samples };
})()`;

const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };
const near = (rgb, target, tolerance) => rgb.every((value, i) => Math.abs(value - target[i]) <= tolerance);
const HOME = [20, 60, 200];
const CHECKOUT = [230, 120, 20];
const MIDPOINT = HOME.map((value, i) => (value + CHECKOUT[i]) / 2);

// A timeout rejects into the same catch and finally as any other failure,
// so Chrome is stopped and the temporary profile removed either way.
let timer;
const timedOut = new Promise((_resolve, reject) => {
  timer = setTimeout(() => reject(new Error(`timed out after ${TIMEOUT_MS / 1000}s`)), TIMEOUT_MS);
});

let exitCode = 1;
try {
  await Promise.race([timedOut, (async () => {
    const port = await devToolsPort();
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(`${origin}/host.html`)}`, { method: 'PUT' })).json();
    const cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Runtime.enable');
    await new Promise(resolve => setTimeout(resolve, 300));

    for (const [label, width, height] of [['1080p', 1920, 1080], ['4K', 3840, 2160]]) {
      const html = framePage(origin, width, height);
      const report = await cdp.evaluate(`new Promise(resolve => {
        window.addEventListener('message', function onMessage(event) {
          if (!event.data || !event.data.protovidEncoderReport) return;
          window.removeEventListener('message', onMessage);
          document.querySelectorAll('iframe').forEach(frame => frame.remove());
          resolve(event.data.protovidEncoderReport);
        });
        const frame = document.createElement('iframe');
        frame.src = 'data:text/html;base64,' + ${JSON.stringify(Buffer.from(html).toString('base64'))};
        document.body.appendChild(frame);
      })`);

      if (report.error) {
        failures.push(`${label}: export threw: ${report.error}`);
        continue;
      }
      check(!report.blockedRequests, `${label}: tried to reach ${report.blockedRequests}`);
      check(report.isSecureContext === false, `${label}: the test frame was a secure context, so it does not match Figma`);
      check(report.webmAvailable === false, `${label}: WebM was offered without WebCodecs`);
      check(report.encoder === 'wasm', `${label}: encoder was ${report.encoder} (${report.encoderFallbackReason || 'no reason'}), expected wasm`);
      check(report.deliveryProfile === 'requested', `${label}: delivery profile was ${report.deliveryProfile}`);
      check(report.width === width && report.height === height, `${label}: encoder reported ${report.width}x${report.height}`);

      // 2 s hold, 9 dissolve frames (0.3 s), 2 s hold, at 30 fps.
      const decoded = await cdp.evaluate(sampleVideo(report.mp4Base64, [1.0, 64 / 30 + 0.001, 3.5]));
      const [still, dissolve, end] = decoded.samples;
      check(decoded.width === width && decoded.height === height, `${label}: decoded ${decoded.width}x${decoded.height}`);
      check(Math.abs(decoded.duration - 129 / 30) < 0.05, `${label}: duration ${decoded.duration.toFixed(3)} s, expected ${(129 / 30).toFixed(3)} s`);
      check(near(still.rgb, HOME, 12), `${label}: first screen at 1.0 s is ${still.rgb}, expected about ${HOME}`);
      check(near(dissolve.rgb, MIDPOINT, 20), `${label}: mid-dissolve at ${dissolve.time.toFixed(3)} s is ${dissolve.rgb}, expected about ${MIDPOINT.map(Math.round)}`);
      check(near(end.rgb, CHECKOUT, 12), `${label}: second screen at 3.5 s is ${end.rgb}, expected about ${CHECKOUT}`);
      if (process.env.PROTOVID_ENCODER_OUTPUT_DIR) {
        fs.mkdirSync(process.env.PROTOVID_ENCODER_OUTPUT_DIR, { recursive: true });
        fs.writeFileSync(path.join(process.env.PROTOVID_ENCODER_OUTPUT_DIR, `encoder-${label}.mp4`), Buffer.from(report.mp4Base64, 'base64'));
      }
      console.log(`${label}: ${report.encoder} encoder, ${decoded.width}x${decoded.height}, ${decoded.duration.toFixed(2)} s, `
        + `${Math.round(report.mp4Base64.length * 0.75 / 1024)} KB, encoded in ${report.encodeMs} ms `
        + `(frame: secure=${report.isSecureContext}, had VideoEncoder=${report.hadVideoEncoder})`);
    }
    cdp.socket.close();
    if (failures.length) {
      console.error(`Encoder validation failed:\n- ${failures.join('\n- ')}`);
    } else {
      console.log('Encoder validation passed: MP4s made without WebCodecs keep their resolution and transitions.');
      exitCode = 0;
    }
  })()]);
} catch (error) {
  console.error(`Encoder validation could not run: ${error.stack || error.message}`);
} finally {
  clearTimeout(timer);
  chrome.kill();
  server.close();
  await new Promise(resolve => setTimeout(resolve, 200));
  fs.rmSync(workDir, { recursive: true, force: true });
}
process.exit(exitCode);
