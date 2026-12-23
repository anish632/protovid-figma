// Runs the headless Chrome checks end to end (the UI in validate-plugin-ui.mjs,
// Smart Animate frames in validate-smart-animate.mjs): serves the UI harness,
// starts Chrome, validates, and cleans up. Part of `npm test` so the
// validator cannot silently drift from the UI again (it did between 1.3.24
// and 1.3.29). Set CHROME_PATH to use another Chrome/Chromium binary, or
// SKIP_UI_VALIDATION=1 on machines without one.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Serve only what the harness needs; the repo root also holds .env files.
const SERVED_DIRS = new Set(['test', 'dist']);
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].map((name) => {
      const found = spawnSync('which', [name], { encoding: 'utf8' });
      return found.status === 0 ? found.stdout.trim() : null;
    }),
  ];
  return candidates.find(candidate => candidate && fs.existsSync(candidate)) || null;
}

function startServer() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const file = path.resolve(root, `.${pathname}`);
    const [topLevel] = path.relative(root, file).split(path.sep);
    if (!SERVED_DIRS.has(topLevel) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function waitForDevToolsPort(profileDir, chrome) {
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

if (process.env.SKIP_UI_VALIDATION === '1') {
  console.log('UI validation skipped (SKIP_UI_VALIDATION=1).');
  process.exit(0);
}

const chromePath = findChrome();
if (!chromePath) {
  console.error('UI validation needs Chrome or Chromium. Set CHROME_PATH, or SKIP_UI_VALIDATION=1 to skip.');
  process.exit(1);
}
if (!fs.existsSync(path.join(root, 'dist/ui.html'))) {
  console.error('dist/ui.html is missing; run `npm run build` first.');
  process.exit(1);
}

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'protovid-ui-chrome-'));
const server = await startServer();
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank',
], { stdio: 'ignore' });

const TIMEOUT_MS = 5 * 60 * 1000;
let exitCode = 1;
try {
  const chromePort = await waitForDevToolsPort(profileDir, chrome);
  exitCode = 0;
  for (const script of ['validate-smart-animate.mjs', 'validate-plugin-ui.mjs']) {
    if (exitCode !== 0) break;
    // Async on purpose: this process also serves the harness, so a blocking
    // spawnSync would stall every page load the validator makes.
    const validation = spawn(process.execPath, [path.join(root, 'scripts', script)], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, CHROME_PORT: chromePort, PROTOVID_UI_ORIGIN: `http://127.0.0.1:${server.address().port}` },
    });
    const timer = setTimeout(() => {
      console.error(`${script} timed out after ${TIMEOUT_MS / 1000}s.`);
      validation.kill();
    }, TIMEOUT_MS);
    exitCode = await new Promise(resolve => validation.on('exit', code => resolve(code ?? 1)));
    clearTimeout(timer);
  }
} catch (error) {
  exitCode = 1;
  console.error(`UI validation could not start: ${error.message}`);
} finally {
  chrome.kill();
  server.close();
  await new Promise(resolve => setTimeout(resolve, 200));
  fs.rmSync(profileDir, { recursive: true, force: true });
}
process.exit(exitCode);
