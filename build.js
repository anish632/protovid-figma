const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');
const h264WasmPlugin = require('./scripts/h264WasmPlugin.cjs');

const isWatch = process.argv.includes('--watch');

// Ensure dist directory exists
if (!fs.existsSync('dist')) {
  fs.mkdirSync('dist');
}

// Build main plugin code (runs in Figma sandbox)
const buildCode = () => {
  return esbuild.build({
    entryPoints: ['src/code.ts'],
    bundle: true,
    outfile: 'dist/code.js',
    target: 'es2017',
    platform: 'node',
    tsconfig: 'tsconfig.json',
    logLevel: 'info',
  });
};

// Build UI (runs in iframe)
const buildUI = () => {
  return esbuild.build({
    entryPoints: ['src/ui.tsx'],
    bundle: true,
    outfile: 'dist/ui.js',
    target: 'es2020',
    platform: 'browser',
    tsconfig: 'tsconfig.json',
    jsxFactory: 'h',
    jsxFragment: 'Fragment',
    plugins: [h264WasmPlugin],
    logLevel: 'info',
  });
};

// Node build of the MP4 rewriter, for test/mp4Remux.test.js.
const buildMp4Remux = () => {
  return esbuild.build({
    entryPoints: ['src/mp4Remux.ts'],
    bundle: true,
    outfile: 'dist/mp4Remux.js',
    target: 'es2020',
    platform: 'node',
    tsconfig: 'tsconfig.json',
    logLevel: 'info',
  });
};

const buildMatcher = () => {
  return esbuild.build({
    entryPoints: ['src/smartAnimateMatcher.ts'],
    bundle: true,
    outfile: 'dist/smartAnimateMatcher.js',
    target: 'es2017',
    platform: 'node',
    tsconfig: 'tsconfig.json',
    logLevel: 'info',
  });
};

const buildUIModel = () => {
  return esbuild.build({
    entryPoints: ['src/uiModel.ts'],
    bundle: true,
    outfile: 'dist/uiModel.js',
    target: 'es2017',
    platform: 'node',
    tsconfig: 'tsconfig.json',
    logLevel: 'info',
  });
};

const buildExportPreflight = () => {
  return esbuild.build({
    entryPoints: ['src/exportPreflight.ts'],
    bundle: true,
    outfile: 'dist/exportPreflight.js',
    target: 'es2017',
    platform: 'node',
    tsconfig: 'tsconfig.json',
    logLevel: 'info',
  });
};

const buildExportAnalytics = () => {
  return esbuild.build({
    entryPoints: ['src/exportAnalytics.ts'],
    bundle: true,
    outfile: 'dist/exportAnalytics.js',
    target: 'es2017',
    platform: 'node',
    tsconfig: 'tsconfig.json',
    logLevel: 'info',
  });
};

// Copy and inject UI HTML
const copyUI = () => {
  const html = fs.readFileSync('src/ui.html', 'utf8');
  const js = fs.readFileSync('dist/ui.js', 'utf8');
  const icon = fs.readFileSync('logo128x128.png').toString('base64');
  const iconDataUrl = `data:image/png;base64,${icon}`;
  const injected = html
    .replace('<!-- INJECT_JS -->', `<script>${js}</script>`)
    .split('__PROTOVID_ICON__')
    .join(iconDataUrl);
  fs.writeFileSync('dist/ui.html', injected);
  // Chrome will not load a data: frame bigger than 2 MB, and Figma's plugin
  // window may be one. As base64, ui.html grows by a third, so keep it under
  // 1.4 MB (1.3.31 was 0.55 MB; the bundled H.264 encoder adds about 0.5 MB).
  const limit = 1.4 * 1024 * 1024;
  const size = Buffer.byteLength(injected);
  if (size > limit) {
    throw new Error(`dist/ui.html is ${(size / 1048576).toFixed(2)} MB; keep it under 1.4 MB or Figma may not open the plugin window`);
  }
};

const build = async () => {
  try {
    await buildCode();
    await buildUI();
    await buildMatcher();
    await buildUIModel();
    await buildExportPreflight();
    await buildExportAnalytics();
    await buildMp4Remux();
    copyUI();
    console.log('✅ Build complete');
  } catch (error) {
    console.error('❌ Build failed:', error);
    process.exit(1);
  }
};

if (isWatch) {
  console.log('👀 Watching for changes...');
  const chokidar = require('chokidar');
  chokidar.watch('src/**/*').on('change', () => {
    console.log('🔄 Rebuilding...');
    build();
  });
}

build();
