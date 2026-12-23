// Decides how a Smart Animate transition is rebuilt from two screens. Works on
// plain snapshots of the layer trees, so it needs neither the Figma API nor a
// canvas.
//
// Moving layers are baked into both screen images, so drawing them on top of a
// crossfade would show them twice. The transition is instead redrawn from its
// parts: containers simple enough to redraw become boxes, everything else is an
// image of a whole layer. Exporting whole layers keeps their own clipping,
// masks, opacity and rotation intact.

export interface LayerBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The fill of a layer that can be redrawn as a rounded rectangle. */
export interface BoxStyle {
  color: [number, number, number, number]; // red, green and blue 0-255, alpha 0-1
  radii: [number, number, number, number]; // clockwise from the top left
}

export interface LayerSnapshot {
  id: string;
  name: string;
  type: string;
  bounds: LayerBounds;              // page coordinates
  renderBounds: LayerBounds | null; // same, with shadows and outside strokes
  opacity: number;
  rotation: number;
  /** Set when the layer without its children is only a filled rectangle. */
  box: BoxStyle | null;
  /** True when children can be drawn one by one over `box` without a visible difference. */
  separable: boolean;
  clips: boolean;
  /** True when any proportions can be drawn by stretching the image. */
  stretchable: boolean;
  /** Blend modes and background blurs change with what is behind them. */
  needsBackdrop: boolean;
  children: LayerSnapshot[];        // visible ones, bottom to top
}

export interface PlannedBox {
  kind: 'box';
  source: LayerSnapshot;
  destination: LayerSnapshot;
  children: PlannedItem[];
}

/** An image of a layer. With one side missing it fades in place. */
export interface PlannedLayer {
  kind: 'layer';
  source?: LayerSnapshot;
  destination?: LayerSnapshot;
}

export type PlannedItem = PlannedBox | PlannedLayer;

export interface SceneBoxSide extends BoxStyle {
  bounds: LayerBounds;
}

export interface SceneBox {
  kind: 'box';
  source: SceneBoxSide;
  destination: SceneBoxSide;
  clips: boolean;
  children: SceneItem[];
}

export interface SceneLayerSide {
  bounds: LayerBounds;
  /** Where the image goes; larger than `bounds` for layers with a shadow. */
  imageBounds: LayerBounds;
  /** Missing for a fully transparent layer. */
  imageData?: Uint8Array;
}

export interface SceneLayer {
  kind: 'layer';
  source?: SceneLayerSide;
  destination?: SceneLayerSide;
  /** Both images are the same, so only one has to be drawn. */
  identical?: boolean;
}

export type SceneItem = SceneBox | SceneLayer;

/** What the encoder draws. Bounds are pixels of the exported screen images. */
export type SmartAnimateScene = SceneBox;

// Figma rounds text and auto layout sizes, so equal layers can differ slightly.
const SIZE_TOLERANCE = 1;

export function normalizeLayerName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[-_]+/g, ' ');
}

/** Page coordinates to pixels of a screen image whose top left is at `origin`. */
export function toFramePixels(bounds: LayerBounds, origin: { x: number; y: number }, scale: number): LayerBounds {
  return {
    x: (bounds.x - origin.x) * scale,
    y: (bounds.y - origin.y) * scale,
    width: bounds.width * scale,
    height: bounds.height * scale,
  };
}

// Component swaps change the type of a container but not its identity.
const CONTAINER_TYPES = new Set(['FRAME', 'GROUP', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET']);

function siblingKeys(layers: LayerSnapshot[]): string[] {
  const seen = new Map<string, number>();
  return layers.map(layer => {
    const type = CONTAINER_TYPES.has(layer.type) ? 'CONTAINER' : layer.type;
    const key = `${type}:${normalizeLayerName(layer.name)}`;
    const index = seen.get(key) || 0;
    seen.set(key, index + 1);
    return `${key}#${index}`;
  });
}

/**
 * Pairs the children of two matched containers as Figma does: by name within
 * the same parent. Repeated names pair up in order.
 */
export function matchSiblings(source: LayerSnapshot[], destination: LayerSnapshot[]) {
  const destinationIndexes = new Map(siblingKeys(destination).map((key, index) => [key, index]));
  const pairs: Array<{ source: number; destination: number }> = [];
  siblingKeys(source).forEach((key, index) => {
    const match = destinationIndexes.get(key);
    if (match !== undefined) pairs.push({ source: index, destination: match });
  });
  return pairs;
}

function close(a: number, b: number, tolerance = SIZE_TOLERANCE): boolean {
  return Math.abs(a - b) <= tolerance;
}

function overlaps(a: LayerSnapshot, b: LayerSnapshot): boolean {
  const first = a.renderBounds || a.bounds;
  const second = b.renderBounds || b.bounds;
  return first.x < second.x + second.width && second.x < first.x + first.width &&
    first.y < second.y + second.height && second.y < first.y + first.height;
}

/** The uniform factor between two sizes, or null when the proportions change. */
function uniformScale(source: LayerSnapshot, destination: LayerSnapshot): number | null {
  const a = source.bounds;
  const b = destination.bounds;
  if (close(a.width, b.width) && close(a.height, b.height)) return 1;
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return null;
  // Measured on the longer side, where rounding matters least.
  const scale = a.width >= a.height ? b.width / a.width : b.height / a.height;
  return close(a.width * scale, b.width) && close(a.height * scale, b.height) ? scale : null;
}

/** True when both layers have the same descendants in the same places, up to `scale`. */
function sameArrangement(source: LayerSnapshot, destination: LayerSnapshot, scale: number): boolean {
  if (source.children.length !== destination.children.length) return false;
  const destinationKeys = siblingKeys(destination.children);
  return siblingKeys(source.children).every((key, index) => {
    if (key !== destinationKeys[index]) return false;
    const a = source.children[index];
    const b = destination.children[index];
    return a.rotation === b.rotation &&
      close((a.bounds.x - source.bounds.x) * scale, b.bounds.x - destination.bounds.x) &&
      close((a.bounds.y - source.bounds.y) * scale, b.bounds.y - destination.bounds.y) &&
      close(a.bounds.width * scale, b.bounds.width) &&
      close(a.bounds.height * scale, b.bounds.height) &&
      sameArrangement(a, b, scale);
  });
}

/** Overlapping layers that swap places would jump at one end of the transition. */
function keepsPaintOrder(
  source: LayerSnapshot[],
  destination: LayerSnapshot[],
  pairs: Array<{ source: number; destination: number }>
): boolean {
  return pairs.every((a, index) => pairs.slice(index + 1).every(b =>
    (a.source < b.source) === (a.destination < b.destination) ||
    (!overlaps(source[a.source], source[b.source]) &&
      !overlaps(destination[a.destination], destination[b.destination]))
  ));
}

function planChildren(source: LayerSnapshot, destination: LayerSnapshot): PlannedItem[] | null {
  const pairs = matchSiblings(source.children, destination.children);
  if (!keepsPaintOrder(source.children, destination.children, pairs)) return null;

  const pairOfSource = new Map(pairs.map(pair => [pair.source, pair.destination]));
  const pairOfDestination = new Map(pairs.map(pair => [pair.destination, pair.source]));
  const planned = destination.children.map((child, index): PlannedItem[] => {
    const match = pairOfDestination.get(index);
    return match === undefined
      ? [{ kind: 'layer', destination: child }]
      : planPair(source.children[match], child);
  });

  // Leaving layers go right above the sibling they were above on the way out.
  const leavingBelow: PlannedItem[] = [];
  let above = leavingBelow;
  source.children.forEach((child, index) => {
    const match = pairOfSource.get(index);
    if (match === undefined) above.push({ kind: 'layer', source: child });
    else above = planned[match];
  });
  return [...leavingBelow, ...planned.flat()];
}

function planBox(source: LayerSnapshot, destination: LayerSnapshot): PlannedBox | null {
  if (!source.separable || !destination.separable || source.clips !== destination.clips) return null;
  const children = planChildren(source, destination);
  return children && { kind: 'box', source, destination, children };
}

function planPair(source: LayerSnapshot, destination: LayerSnapshot): PlannedItem[] {
  const whole: PlannedItem[] = [{ kind: 'layer', source, destination }];
  const sameRotation = close(source.rotation, destination.rotation, 0.01);
  const scale = uniformScale(source, destination);

  // A card that only moves is one image, however many layers it holds.
  if (source.children.length > 0 && sameRotation && scale === 1 && sameArrangement(source, destination, 1)) {
    return whole;
  }

  const box = planBox(source, destination);
  if (box) return [box];

  // The image can stand in for the layer when it only moves, or grows evenly.
  if (sameRotation && (
    scale === 1 ||
    (scale !== null && sameArrangement(source, destination, scale)) ||
    (source.stretchable && destination.stretchable)
  )) {
    return whole;
  }

  // Anything else would look distorted on the way, so it crossfades in place.
  return [{ kind: 'layer', source }, { kind: 'layer', destination }];
}

/** Returns null when the whole transition has to stay a crossfade. */
export function planSmartAnimate(source: LayerSnapshot, destination: LayerSnapshot): PlannedBox | null {
  return planBox(source, destination);
}
