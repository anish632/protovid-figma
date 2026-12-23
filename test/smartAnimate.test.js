const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { layer, solid, createFigma, pngHeader } = require('./support/fakeFigma.js');

function load(file, figma) {
  const { outputFiles } = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '../src', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node',
  });
  const module = { exports: {} };
  const quiet = { ...console, warn() {} };
  new Function('module', 'exports', 'figma', 'console', outputFiles[0].text)(module, module.exports, figma, quiet);
  return module.exports;
}

function screen(x, children, props = {}) {
  return layer('FRAME', `Screen ${x}`, x, -1200, 400, 300, { fill: 'white', clipsContent: true, ...props }, children);
}

const title = (x, y, props) => layer('TEXT', 'Title', x, y, 100, 20, props);

/** Runs the real capture of two screens, exported at double size. */
async function capture(source, destination, exporter = async (node, settings) => pngHeader(node, settings)) {
  const exports = [];
  const figma = createFigma([source, destination], (node, settings) => {
    exports.push({ name: node.name, id: node.id, settings });
    return exporter(node, settings);
  });
  const { addSmartAnimateScenes } = load('sandbox/prototypeGraph.ts', figma);
  const frames = [source, destination].map(node => ({
    nodeId: node.id, nodeName: node.name, exportScale: 2, width: node.width * 2, height: node.height * 2,
    imageData: pngHeader(node, { constraint: { value: 2 } }), transitionIn: null,
  }));
  frames[1].transitionIn = { type: 'SMART_ANIMATE', duration: 0.3, easing: 'LINEAR' };
  await addSmartAnimateScenes(frames);
  return { scene: frames[1].transitionIn.smartAnimateScene, transition: frames[1].transitionIn, exports };
}

test('layer positions are measured from their screen, not the page', async () => {
  const { scene } = await capture(screen(5000, [title(20, 30)]), screen(5900, [title(250, 200)]));
  assert.deepEqual(scene.source.bounds, { x: 0, y: 0, width: 800, height: 600 });
  assert.deepEqual(scene.children[0].source.bounds, { x: 40, y: 60, width: 200, height: 40 });
  assert.deepEqual(scene.children[0].destination.bounds, { x: 500, y: 400, width: 200, height: 40 });
});

test('a layer image with a shadow is placed by its render bounds', async () => {
  const effects = [{ type: 'DROP_SHADOW', visible: true, radius: 5 }];
  const { scene, exports } = await capture(screen(5000, [title(20, 30, { effects })]), screen(5900, [title(50, 30)]));
  const { source, destination } = scene.children[0];
  assert.deepEqual(source.bounds, { x: 40, y: 60, width: 200, height: 40 });
  assert.deepEqual(source.imageBounds, { x: 20, y: 40, width: 240, height: 80 });
  assert.deepEqual(destination.imageBounds, destination.bounds);
  assert.deepEqual(exports.map(entry => entry.settings.useAbsoluteBounds), [false, true]);
});

test('a masked, clipped or see-through group is exported whole', async () => {
  const groups = {
    mask: () => layer('GROUP', 'Group', 0, 0, 80, 80, {}, [
      layer('ELLIPSE', 'Mask', 0, 0, 40, 40, { fill: 'black', isMask: true }), title(0, 0)]),
    opacity: () => layer('GROUP', 'Group', 0, 0, 80, 80, { opacity: 0.5 }, [title(0, 0)]),
    border: () => layer('FRAME', 'Group', 0, 0, 80, 80, { strokes: [solid('black')], clipsContent: true }, [title(0, 0)]),
  };
  for (const [name, group] of Object.entries(groups)) {
    const moved = { ...group(), x: 200 };
    moved.children[moved.children.length - 1].x = 15; // the inside changes too
    const { scene, exports } = await capture(screen(5000, [group()]), screen(5900, [moved]));
    assert.equal(scene.children.length, 1, name);
    assert.deepEqual(exports.map(entry => entry.name), ['Group', 'Group'], name);
  }
});

test('what a scene cannot show leaves the plain crossfade', async () => {
  const cases = {
    'blend mode': [title(20, 30, { blendMode: 'MULTIPLY' })],
    'background blur': [title(20, 30, { effects: [{ type: 'BACKGROUND_BLUR', visible: true, radius: 4 }] })],
    'nested blend mode': [layer('GROUP', 'Group', 0, 0, 80, 80, {}, [title(0, 0, { blendMode: 'SCREEN' })])],
    'mask over the screen': [layer('ELLIPSE', 'Mask', 0, 0, 40, 40, { isMask: true }), title(20, 30)],
  };
  for (const [name, children] of Object.entries(cases)) {
    const { scene, transition } = await capture(screen(5000, children), screen(5900, [title(50, 30)]));
    assert.equal(scene, null, name);
    assert.equal(transition.type, 'SMART_ANIMATE', name);
  }
  const gradient = screen(5000, [title(20, 30)], { fills: [{ type: 'GRADIENT_LINEAR', visible: true }] });
  assert.equal((await capture(gradient, screen(5900, [title(50, 30)]))).scene, null, 'gradient background');
  const busy = Array.from({ length: 100 }, (_, index) => layer('TEXT', `Text ${index}`, 0, 0, 10, 10));
  assert.equal((await capture(screen(5000, busy), screen(5900, busy.map(node => ({ ...node, id: `${node.id}-copy` }))))).scene, null, 'too many layers');
});

test('failed or unexpected layer exports leave the plain crossfade', async () => {
  const screens = () => [screen(5000, [title(20, 30)]), screen(5900, [title(50, 30)])];
  assert.equal((await capture(...screens(), async () => { throw new Error('export failed'); })).scene, null);
  assert.equal((await capture(...screens(), async (node, settings) =>
    pngHeader(node, { ...settings, constraint: { value: 1 } }))).scene, null, 'wrong size');
});

const image = new Uint8Array(1);
const otherImage = new Uint8Array(1);
const side = (x, y, width, height, imageData = image) => {
  const bounds = { x, y, width, height };
  return { bounds, imageBounds: bounds, imageData };
};

test('matched layers move in a straight line between both positions', () => {
  const { mapScreens, placeLayer } = load('smartAnimateScene.ts');
  const size = { width: 800, height: 600 };
  // Half the size of the screens, one pixel in from the left for padding.
  const mappings = mapScreens(size, size, { x: 1, y: 0, width: 400, height: 300 });
  const moving = { kind: 'layer', source: side(40, 60, 200, 40), destination: side(440, 260, 400, 80, otherImage) };

  assert.deepEqual(placeLayer(moving, mappings, 0), [{ imageData: image, opacity: 1, rect: { x: 21, y: 30, width: 100, height: 20 } }]);
  assert.deepEqual(placeLayer(moving, mappings, 0.5).map(({ opacity, rect }) => ({ opacity, rect })), [
    { opacity: 0.5, rect: { x: 121, y: 80, width: 150, height: 30 } },
    { opacity: 0.5, rect: { x: 121, y: 80, width: 150, height: 30 } },
  ]);
  assert.deepEqual(placeLayer(moving, mappings, 1), [{ imageData: otherImage, opacity: 1, rect: { x: 221, y: 130, width: 200, height: 40 } }]);

  const identical = placeLayer({ ...moving, identical: true }, mappings, 0.5);
  assert.deepEqual(identical.map(({ opacity }) => opacity), [1], 'equal images are drawn once, at full strength');
  assert.equal(Math.round(placeLayer(moving, mappings, 1.1)[0].rect.x), 241, 'easings may overshoot the position');
});

test('positions follow the letterboxed screen', () => {
  const { mapScreens, placeLayer } = load('smartAnimateScene.ts');
  const mappings = mapScreens({ width: 800, height: 600 }, { width: 400, height: 600 }, { x: 0, y: 0, width: 400, height: 300 });
  const [{ rect }] = placeLayer({ kind: 'layer', source: side(0, 0, 100, 100), destination: side(0, 0, 100, 100, otherImage) }, mappings, 1);
  assert.deepEqual(rect, { x: 100, y: 0, width: 50, height: 50 });
});

test('unmatched layers fade where they are', () => {
  const { mapScreens, placeLayer } = load('smartAnimateScene.ts');
  const size = { width: 800, height: 600 };
  const mappings = mapScreens(size, size, { x: 0, y: 0, ...size });
  const at = { x: 40, y: 60, width: 200, height: 40 };
  assert.deepEqual(placeLayer({ kind: 'layer', source: side(40, 60, 200, 40) }, mappings, 0.25), [{ imageData: image, opacity: 0.75, rect: at }]);
  assert.deepEqual(placeLayer({ kind: 'layer', destination: side(40, 60, 200, 40) }, mappings, 0.25), [{ imageData: image, opacity: 0.25, rect: at }]);
});

test('the end point check notices a small missing layer but not antialiasing', () => {
  const { looksSame } = load('smartAnimateScene.ts');
  const picture = paint => {
    const pixels = new Uint8ClampedArray(64 * 64 * 4).fill(255);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) pixels.fill(paint(x, y), (y * 64 + x) * 4, (y * 64 + x) * 4 + 3);
    return pixels;
  };
  const icon = picture((x, y) => (x >= 20 && x < 32 && y >= 20 && y < 32 ? 0 : 255));
  const softIcon = picture((x, y) => (x >= 20 && x < 32 && y >= 20 && y < 32 ? (x === 20 ? 128 : 0) : 255));
  assert.equal(looksSame(icon, softIcon, 64, 64), true);
  assert.equal(looksSame(icon, picture(() => 255), 64, 64), false);
});
