// Renders Smart Animate transitions in headless Chrome with the real capture and
// encoder code and checks the pixels. Figma itself is replaced by
// test/support/fakeFigma.js. Started by run-ui-validation.mjs.
// Set SMART_ANIMATE_FRAMES to a folder to also save the frames as PNGs.
import esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpClient, createTarget } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const framesDir = process.env.SMART_ANIMATE_FRAMES;

const { outputFiles } = await esbuild.build({
  stdin: {
    contents: `
      export { addSmartAnimateScenes } from './src/sandbox/prototypeGraph.ts';
      export { renderTimeline } from './src/encoder.ts';
    `,
    resolveDir: root,
  },
  bundle: true, write: false, format: 'iife', globalName: 'protovid', platform: 'browser',
});

// Runs in the page.
async function renderScenario(name) {
  const { layer, solid, createFigma, renderPng } = window.fakeFigma;
  // Far from the page origin, where page and frame coordinates differ.
  const screen = (offset, children, props = {}) => layer(
    'FRAME', `Screen ${offset}`, 5000 + offset, -1200, props.width || 400, props.height || 300,
    { fill: 'white', clipsContent: true, ...props }, children
  );
  const square = (x, y, props = {}) => layer('RECTANGLE', 'Square', x, y, 60, 60, { fill: 'red', ...props });
  const title = () => layer('TEXT', 'Title', 20, 10, 200, 30);

  // Everything a single layer image has to get right on its own: clipping,
  // a mask, group opacity over overlapping children, a border and a shadow.
  const card = (x, y) => layer('FRAME', 'Card', x, y, 140, 100, {
    fill: 'grey', cornerRadius: 16, clipsContent: true, strokes: [solid('black')],
  }, [
    layer('RECTANGLE', 'Photo', -20, -20, 180, 60, { fills: [{ type: 'GRADIENT_LINEAR', visible: true }] }),
    layer('GROUP', 'Avatar', 10, 30, 40, 40, {}, [
      layer('ELLIPSE', 'Mask', 10, 30, 40, 40, { fill: 'black', isMask: true }),
      layer('RECTANGLE', 'Face', 0, 20, 80, 80, { fill: 'green' }),
    ].map(child => ({ ...child, x: child.x - 10, y: child.y - 30 }))),
    layer('GROUP', 'Badge', 80, 50, 50, 40, { opacity: 0.5 }, [
      layer('RECTANGLE', 'Back', 0, 0, 30, 30, { fill: 'blue' }),
      layer('RECTANGLE', 'Front', 15, 10, 30, 30, { fill: 'red' }),
    ]),
  ]);

  const scenarios = {
    move: () => [screen(0, [title(), square(20, 200)]), screen(900, [title(), square(320, 80)])],
    card: () => [screen(0, [title(), card(10, 60)]), screen(900, [title(), card(240, 180)])],
    nested: () => {
      const panel = (width, inner) => layer('FRAME', 'Panel', 20, 60, width, 200, { fill: 'grey', cornerRadius: 20, clipsContent: true }, inner);
      return [
        screen(0, [panel(100, [square(10, 10), layer('TEXT', 'Old', 10, 150, 60, 24)])]),
        screen(900, [panel(360, [square(330, 130, { fill: 'blue' }), layer('TEXT', 'New', 100, 20, 60, 24)])]),
      ];
    },
    rotated: () => {
      const bar = (x, y) => layer('RECTANGLE', 'Bar', x, y, 100, 20, { fill: 'red', rotation: 45 });
      return [screen(0, [bar(20, 60)]), screen(900, [bar(260, 200)])];
    },
    spinning: () => {
      const bar = (x, y, rotation) => layer('RECTANGLE', 'Bar', x, y, 100, 20, { fill: 'red', rotation });
      return [screen(0, [title(), bar(20, 60, 0)]), screen(900, [title(), bar(260, 200, 45)])];
    },
    shadow: () => {
      const button = (x, y) => layer('RECTANGLE', 'Button', x, y, 80, 40, { fill: 'blue', effects: [{ type: 'DROP_SHADOW', visible: true, radius: 12 }] });
      return [screen(0, [button(40, 60)]), screen(900, [button(280, 200)])];
    },
    offscreen: () => {
      const menu = x => layer('FRAME', 'Menu', x, 0, 160, 300, { fill: 'blue' }, [layer('TEXT', 'Home', 20, 40, 100, 30, { textColor: '#fff' })]);
      return [screen(0, [title(), menu(-160)]), screen(900, [title(), menu(0)])];
    },
    // Small text at fractional positions, where every layer is antialiased
    // differently on its own than as part of the screen.
    dense: () => {
      const rows = offset => Array.from({ length: 24 }, (_, index) =>
        layer('TEXT', `Row ${index} with some small text in it`, 10.3 + (index % 2) * 190.7, 40.6 + Math.floor(index / 2) * 20.37, 180, 11.3, { textColor: '#000' }))
        .concat(square(20.4 + offset, 5.7, { width: 30, height: 30 }));
      return [screen(0, rows(0)), screen(900, rows(300))];
    },
    letterbox: () => [screen(0, [square(20, 200)]), screen(900, [square(120, 20)], { width: 200, height: 300 })],
    multiply: () => [screen(0, [title(), square(20, 200, { blendMode: 'MULTIPLY' })]), screen(900, [title(), square(320, 80, { blendMode: 'MULTIPLY' })])],
    // Exports that do not look like the layer on screen must be noticed.
    wrongImage: () => [screen(0, [title(), card(10, 60)]), screen(900, [title(), card(240, 180)])],
  };

  const screens = scenarios[name]();
  const exporter = async (node, settings) => {
    if (name !== 'wrongImage' || node.name !== 'Card') return renderPng(node, settings);
    const recolored = { ...node, children: [], fills: [solid('green')] };
    return renderPng(recolored, settings);
  };
  window.figma = createFigma(screens, exporter);

  const exportScale = name === 'dense' ? 2.37 : 2;
  const frames = [];
  for (const node of screens) {
    frames.push({
      nodeId: node.id, nodeName: node.name, exportScale,
      width: node.width * exportScale, height: node.height * exportScale,
      imageData: await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: exportScale } }),
      transitionIn: null,
    });
  }
  frames[1].transitionIn = { type: 'SMART_ANIMATE', duration: 0.3, easing: 'LINEAR' };
  await window.protovid.addSmartAnimateScenes(frames);

  // Half the size of the exports, like a 720p or GIF export of larger frames.
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 300;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const output = [];
  const emit = async source => {
    output.push({
      pixels: source.getContext('2d').getImageData(0, 0, 400, 300).data,
      png: source.toDataURL('image/png'),
    });
  };
  const render = async input => {
    output.length = 0;
    await window.protovid.renderTimeline(input, ctx, canvas, 400, 300, 400, 300, false, () => {}, emit, {});
    return [...output];
  };
  const animated = await render(frames);
  const crossfade = await render(frames.map(frame => ({ ...frame, transitionIn: frame.transitionIn && { ...frame.transitionIn, smartAnimateScene: null } })));

  // Center and size of the pixels that are clearly red, blue and so on.
  const measure = (pixels, test) => {
    let count = 0, sumX = 0, sumY = 0, left = 400, right = -1, top = 300, bottom = -1;
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
      const i = (y * 400 + x) * 4;
      if (!test(pixels[i], pixels[i + 1], pixels[i + 2])) continue;
      count++; sumX += x + 0.5; sumY += y + 0.5;
      left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
    }
    return count ? { count, x: sumX / count, y: sumY / count, left, right, top, bottom } : { count: 0 };
  };
  const difference = (a, b) => {
    let largest = 0;
    for (let i = 0; i < a.length; i++) largest = Math.max(largest, Math.abs(a[i] - b[i]));
    return largest;
  };
  const at = (pixels, x, y) => Array.from(pixels.slice((y * 400 + x) * 4, (y * 400 + x) * 4 + 3));

  return {
    hasScene: Boolean(frames[1].transitionIn.smartAnimateScene),
    isCrossfade: animated.every((frame, index) => difference(frame.pixels, crossfade[index].pixels) === 0),
    frames: animated.map(({ pixels, png }) => ({
      png,
      red: measure(pixels, (r, g, b) => r > 200 && g < 60 && b < 60),
      pink: measure(pixels, (r, g, b) => r > 200 && g < 230 && Math.abs(g - b) < 20),
      green: measure(pixels, (r, g, b) => g > 130 && r < 40 && b < 40),
      blue: measure(pixels, (r, g, b) => b > 200 && r < 60 && g < 60),
      ink: measure(pixels, (r, g, b) => r < 250 || g < 250 || b < 250),
      samples: { left: at(pixels, 5, 150), right: at(pixels, 395, 150), center: at(pixels, 200, 150) },
    })),
  };
}

const failures = [];
function check(condition, message, detail) {
  if (!condition) failures.push(`${message}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}`);
}
const near = (value, expected, tolerance) => Math.abs(value - expected) <= tolerance;

/** The layer goes from one center to the other in even steps, with its size unchanged. */
function checkMotion(name, blobs, from, to) {
  blobs.forEach((blob, index) => {
    const progress = index / (blobs.length - 1);
    check(blob.count > 0 && near(blob.x, from.x + (to.x - from.x) * progress, 1.5) &&
      near(blob.y, from.y + (to.y - from.y) * progress, 1.5), `${name}: frame ${index} is off its path`, blob);
    check(near(blob.count, blobs[0].count, blobs[0].count * 0.12), `${name}: frame ${index} changed size`, blob);
  });
}

const target = await createTarget(process.env.CHROME_PORT || '9222');
const cdp = new CdpClient(target.webSocketDebuggerUrl);
await cdp.connect();
await cdp.send('Runtime.enable');

async function evaluate(expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

await evaluate(await fs.readFile(path.join(root, 'test/support/fakeFigma.js'), 'utf8'));
await evaluate(`${outputFiles[0].text}; window.protovid = protovid;`);

async function render(name) {
  const result = await evaluate(`(${renderScenario})(${JSON.stringify(name)})`);
  if (framesDir) {
    await fs.mkdir(framesDir, { recursive: true });
    for (const [index, frame] of result.frames.entries()) {
      await fs.writeFile(path.join(framesDir, `${name}-${String(index).padStart(2, '0')}.png`), Buffer.from(frame.png.split(',')[1], 'base64'));
    }
  }
  check(result.frames.length === 11, `${name}: expected 9 transition frames between two stills`, result.frames.length);
  return result;
}

try {
  const move = await render('move');
  checkMotion('move', move.frames.map(frame => frame.red), { x: 50, y: 230 }, { x: 350, y: 110 });

  const rotated = await render('rotated');
  checkMotion('rotated', rotated.frames.map(frame => frame.red), { x: 70, y: 70 }, { x: 310, y: 210 });

  const card = await render('card');
  checkMotion('card', card.frames.map(frame => frame.green), { x: 40, y: 110 }, { x: 270, y: 230 });

  const dense = await render('dense');
  checkMotion('dense', dense.frames.map(frame => frame.red), { x: 35.4, y: 20.7 }, { x: 335.4, y: 20.7 });

  const nested = await render('nested');
  check(!nested.isCrossfade, 'nested: should move, not crossfade');
  const middle = nested.frames[5].ink;
  check(near(middle.left, 20, 1) && near(middle.right, 250, 2), 'nested: the panel is not halfway between its widths', middle);

  const shadow = await render('shadow');
  checkMotion('shadow', shadow.frames.map(frame => frame.blue), { x: 80, y: 80 }, { x: 320, y: 220 });

  const offscreen = await render('offscreen');
  check(near(offscreen.frames[5].blue.right, 80, 1.5), 'offscreen: the menu is not halfway in', offscreen.frames[5].blue);

  // The narrow second screen sits between black bars, 100 px in on each side.
  const letterbox = await render('letterbox');
  checkMotion('letterbox', letterbox.frames.map(frame => frame.red), { x: 50, y: 230 }, { x: 250, y: 50 });
  check(letterbox.frames.at(-1).samples.left[0] === 0, 'letterbox: the last still lost its bars');

  // A layer that turns fades in place while the rest of the screen stays put.
  const spinning = await render('spinning');
  check(spinning.hasScene, 'spinning: the screen should still be redrawn');
  check(spinning.frames[5].pink.left < 25 && spinning.frames[5].pink.right > 340, 'spinning: should fade at both places', spinning.frames[5].pink);

  const multiply = await render('multiply');
  check(!multiply.hasScene && multiply.isCrossfade, 'multiply: a blend mode should leave a crossfade');

  const wrongImage = await render('wrongImage');
  check(wrongImage.hasScene && wrongImage.isCrossfade, 'wrongImage: a bad layer image should leave a crossfade');
} catch (error) {
  failures.push(error.stack);
} finally {
  cdp.close();
}

if (failures.length > 0) {
  console.error(`Smart Animate check failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('Smart Animate check passed');
