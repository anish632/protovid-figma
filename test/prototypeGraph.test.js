const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');

function load(file, figma) {
  const { outputFiles } = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '../src', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node',
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'figma', outputFiles[0].text)(module, module.exports, figma);
  return module.exports;
}

function graphOf(edges) {
  const map = new Map(Object.entries(edges).map(([from, to]) => [from, new Set(to)]));
  const ids = new Set([...map.keys(), ...Object.values(edges).flat()]);
  return { edges: map, allFrameIds: ids, transitions: new Map() };
}

function loadGraph(flowStarts) {
  return load('sandbox/prototypeGraph.ts', {
    currentPage: { flowStartingPoints: flowStarts.map(nodeId => ({ nodeId, name: nodeId })) },
    getNodeByIdAsync: async id => ({ id, type: 'FRAME' }),
  });
}

async function defaultRoute(flowStarts, edges) {
  const catalog = await loadGraph(flowStarts).buildPrototypePathCatalog(graphOf(edges));
  return { catalog, frames: catalog.paths.find(path => path.id === catalog.defaultPathId)?.frameIds };
}

test('the default route begins at the flow start set in Figma', async () => {
  const { catalog, frames } = await defaultRoute(['b'], { a: ['b'], b: ['c'] });
  assert.deepEqual(frames, ['b', 'c']);
  assert.ok(catalog.paths.some(path => path.startNodeId === 'a'), 'other routes stay selectable');
});

test('without a flow start the longest route is the default', async () => {
  const { frames } = await defaultRoute([], { a: ['b', 'd'], b: ['c'] });
  assert.deepEqual(frames, ['a', 'b', 'c']);
});

test('a flow start with no connections is not a route', async () => {
  const { catalog } = await defaultRoute(['alone'], {});
  assert.equal(catalog.paths.length, 0);
  assert.equal((await defaultRoute(['alone'], { a: ['b'] })).catalog.paths.length, 1);
});

test('screens of another shape are fitted whole, never stretched', () => {
  const { fitWithin } = load('frameFit.ts');
  assert.deepEqual(fitWithin(1280, 720, 1280, 720), { x: 0, y: 0, width: 1280, height: 720 });
  assert.deepEqual(fitWithin(1279, 720, 1280, 720), { x: 0, y: 0, width: 1280, height: 720 });
  assert.deepEqual(fitWithin(360, 720, 1280, 720), { x: 460, y: 0, width: 360, height: 720 });
  assert.deepEqual(fitWithin(1280, 720, 360, 720), { x: 0, y: 258.5, width: 360, height: 203 });
});
