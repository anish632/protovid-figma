const test = require('node:test');
const assert = require('node:assert/strict');
const { matchSiblings, planSmartAnimate, toFramePixels } = require('../dist/smartAnimateMatcher.js');

function layer(id, name, bounds, extra = {}) {
  const [x, y, width, height] = bounds;
  return {
    id, name, type: 'TEXT', bounds: { x, y, width, height }, renderBounds: { x, y, width, height },
    opacity: 1, rotation: 0, box: null, separable: false, clips: false, stretchable: false,
    needsBackdrop: false, children: [], ...extra,
  };
}

function frame(id, name, bounds, children, extra = {}) {
  return layer(id, name, bounds, {
    type: 'FRAME', separable: true, box: { color: [255, 255, 255, 1], radii: [0, 0, 0, 0] }, children, ...extra,
  });
}

// Compact form of a plan: "a>b" is a matched layer, "a>" leaves, ">b" enters.
function describePlan(item) {
  const ids = `${item.source ? item.source.id : ''}>${item.destination ? item.destination.id : ''}`;
  return item.kind === 'box' ? [ids, item.children.map(describePlan)] : ids;
}

function planChildren(source, destination) {
  const plan = planSmartAnimate(frame('S', 'One', [0, 0, 400, 300], source), frame('D', 'Two', [900, 0, 400, 300], destination));
  return plan && describePlan(plan)[1];
}

test('page coordinates become pixels of the screen image', () => {
  assert.deepEqual(
    toFramePixels({ x: 5020, y: -1100, width: 30, height: 40 }, { x: 5000, y: -1200 }, 2),
    { x: 40, y: 200, width: 60, height: 80 }
  );
});

test('siblings pair by name and type, repeated names in order', () => {
  const source = [layer('a', 'Label', [0, 0, 1, 1]), layer('b', 'Label', [0, 0, 1, 1]), layer('c', 'Icon', [0, 0, 1, 1])];
  const destination = [
    layer('d', 'Icon', [0, 0, 1, 1], { type: 'VECTOR' }),
    layer('e', 'label ', [0, 0, 1, 1]),
    layer('f', 'Label', [0, 0, 1, 1]),
  ];
  assert.deepEqual(matchSiblings(source, destination), [{ source: 0, destination: 1 }, { source: 1, destination: 2 }]);
});

test('a layer that moves is matched, others enter and leave in place', () => {
  assert.deepEqual(planChildren(
    [layer('gone', 'Old', [0, 0, 50, 20]), layer('s', 'Title', [10, 10, 50, 20])],
    [layer('d', 'Title', [950, 200, 50, 20]), layer('new', 'New', [910, 0, 50, 20])]
  ), ['gone>', 's>d', '>new']);
});

test('a leaving layer stays above the sibling it was above', () => {
  assert.deepEqual(planChildren(
    [layer('s1', 'A', [0, 0, 50, 20]), layer('gone', 'Old', [0, 0, 50, 20]), layer('s2', 'B', [0, 0, 50, 20])],
    [layer('d1', 'A', [900, 0, 50, 20]), layer('d2', 'B', [900, 0, 50, 20])]
  ), ['s1>d1', 'gone>', 's2>d2']);
});

test('a container that only moves is one image, one that changes inside is opened', () => {
  const card = (id, x, labelX) => frame(id, 'Card', [x, 50, 100, 100], [layer(`${id}-label`, 'Label', [x + labelX, 60, 40, 20])]);
  assert.deepEqual(planChildren([card('s', 10, 5)], [card('d', 1100, 5)]), ['s>d']);
  assert.deepEqual(planChildren([card('s', 10, 5)], [card('d', 1100, 40)]), [['s>d', ['s-label>d-label']]]);
});

test('layers that would look distorted on the way fade in place', () => {
  const fades = ['s>', '>d'];
  const from = [10, 10, 100, 20];
  assert.deepEqual(planChildren([layer('s', 'Bar', from)], [layer('d', 'Bar', from, { rotation: 45 })]), fades, 'rotation');
  assert.deepEqual(planChildren([layer('s', 'Bar', from)], [layer('d', 'Bar', [910, 10, 200, 20])]), fades, 'proportions');
  assert.deepEqual(planChildren([layer('s', 'Bar', from)], [layer('d', 'Bar', [910, 10, 200, 40])]), ['s>d'], 'even growth');
  const dot = () => ({ stretchable: true, type: 'ELLIPSE' });
  assert.deepEqual(planChildren([layer('s', 'Dot', from, dot())], [layer('d', 'Dot', [910, 10, 200, 20], dot())]), ['s>d'], 'ellipse');
});

test('overlapping layers that swap order cannot be redrawn', () => {
  const low = [layer('s1', 'A', [0, 0, 50, 50]), layer('s2', 'B', [20, 20, 50, 50])];
  const swapped = [layer('d2', 'B', [920, 20, 50, 50]), layer('d1', 'A', [900, 0, 50, 50])];
  assert.equal(planChildren(low, swapped), null);
  // A reordered list has nothing on top of anything else.
  assert.deepEqual(planChildren(
    [layer('s1', 'A', [0, 0, 50, 20]), layer('s2', 'B', [0, 30, 50, 20])],
    [layer('d2', 'B', [900, 0, 50, 20]), layer('d1', 'A', [900, 30, 50, 20])]
  ), ['s2>d2', 's1>d1']);
});

test('a screen that cannot be taken apart stays a crossfade', () => {
  const child = () => [layer('x', 'Title', [10, 10, 50, 20])];
  const plain = frame('S', 'One', [0, 0, 400, 300], child());
  assert.equal(planSmartAnimate(plain, frame('D', 'Two', [900, 0, 400, 300], child(), { separable: false })), null);
  assert.equal(planSmartAnimate(plain, frame('D', 'Two', [900, 0, 400, 300], child(), { clips: true })), null);
});
