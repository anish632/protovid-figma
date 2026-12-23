// Captures what a Smart Animate transition needs from Figma: a snapshot of each
// screen's layers, and images of the layers that move or fade on their own.
// Whenever the result might not look like the prototype it returns null, and the
// transition stays a crossfade.
import {
  planSmartAnimate,
  toFramePixels,
  type BoxStyle,
  type LayerBounds,
  type LayerSnapshot,
  type PlannedItem,
  type SceneBoxSide,
  type SceneItem,
  type SceneLayerSide,
  type SmartAnimateScene,
} from '../smartAnimateMatcher';

// Every layer image is a separate export that the UI holds in memory, so very
// busy transitions stay a crossfade.
const MAX_LAYER_IMAGES = 160;
const MAX_LAYER_PIXELS_PER_SCREEN = 12;
// Exports round to whole pixels at both edges.
const IMAGE_SIZE_TOLERANCE = 2;

const SEPARABLE_TYPES = new Set(['FRAME', 'GROUP', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET', 'RECTANGLE']);
const BACKDROP_EFFECTS = new Set(['BACKGROUND_BLUR', 'GLASS']);
const RADIUS_KEYS = ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'];

export interface CapturedScreen {
  nodeId: string;
  imageData: Uint8Array;
  exportScale: number;
  snapshot: LayerSnapshot | null;
}

function readBounds(rect: any): LayerBounds | null {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(value => typeof value === 'number')) return null;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function visibleOnly(list: any): any[] {
  return Array.isArray(list) ? list.filter(entry => entry && entry.visible !== false) : [];
}

function hasPlainBlend(node: any): boolean {
  return !node.blendMode || node.blendMode === 'NORMAL' || node.blendMode === 'PASS_THROUGH';
}

function hasStrokes(node: any): boolean {
  return visibleOnly(node.strokes).length > 0;
}

// `figma.mixed` values are symbols, so they count as something we cannot redraw.
function readBoxStyle(node: any, opacity: number): BoxStyle | null {
  if (node.fills !== undefined && !Array.isArray(node.fills)) return null;
  const fills = visibleOnly(node.fills);
  if (fills.length > 1) return null;
  const [fill] = fills;
  if (fill && (fill.type !== 'SOLID' || !hasPlainBlend(fill))) return null;

  const radii = RADIUS_KEYS.map(key => {
    const radius = node[key] !== undefined ? node[key] : node.cornerRadius;
    return typeof radius === 'number' ? radius : 0;
  });
  const alpha = fill ? (typeof fill.opacity === 'number' ? fill.opacity : 1) * opacity : 0;
  return {
    color: fill
      ? [Math.round(fill.color.r * 255), Math.round(fill.color.g * 255), Math.round(fill.color.b * 255), alpha]
      : [0, 0, 0, 0],
    radii: radii as BoxStyle['radii'],
  };
}

/** Returns null for layers that show nothing. */
export function snapshotLayer(node: any): LayerSnapshot | null {
  if (node.visible === false) return null;
  const bounds = readBounds(node.absoluteBoundingBox);
  const renderBounds = readBounds(node.absoluteRenderBounds);
  if (!bounds) return null;
  // Lines have no height of their own, only the stroke's.
  if ((bounds.width <= 0 || bounds.height <= 0) && !renderBounds) return null;

  const childNodes: any[] = Array.isArray(node.children) ? [...node.children] : [];
  if (node.itemReverseZIndex === true && node.layoutMode && node.layoutMode !== 'NONE') childNodes.reverse();
  const children = childNodes.map(snapshotLayer).filter((child): child is LayerSnapshot => child !== null);

  const opacity = typeof node.opacity === 'number' ? node.opacity : 1;
  const rotation = typeof node.rotation === 'number' ? node.rotation : 0;
  const effects = visibleOnly(node.effects);
  const isRectangle = node.type === 'RECTANGLE';
  const isPlain = SEPARABLE_TYPES.has(node.type) && rotation === 0 && effects.length === 0 &&
    !hasStrokes(node) && hasPlainBlend(node) && (isRectangle || opacity === 1);
  const box = isPlain ? readBoxStyle(node, opacity) : null;

  return {
    id: node.id,
    name: node.name || node.type,
    type: node.type,
    bounds,
    renderBounds,
    opacity,
    rotation,
    box,
    separable: box !== null &&
      !childNodes.some(child => child.isMask === true && child.visible !== false) &&
      !children.some(child => child.needsBackdrop),
    clips: node.clipsContent === true,
    stretchable: node.type === 'ELLIPSE' && rotation === 0 && effects.length === 0 && !hasStrokes(node),
    needsBackdrop: !hasPlainBlend(node) ||
      effects.some(effect => BACKDROP_EFFECTS.has(effect.type)) ||
      children.some(child => child.needsBackdrop),
    children,
  };
}

/** Reads the size of a PNG from its header. */
export function readPngSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 24 || data[1] !== 0x50 || data[2] !== 0x4e || data[3] !== 0x47) return null;
  const readUint32 = (offset: number) =>
    ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
  return { width: readUint32(16), height: readUint32(20) };
}

function imageCovers(data: Uint8Array, bounds: LayerBounds, scale: number): boolean {
  const size = readPngSize(data);
  return size !== null &&
    Math.abs(size.width - bounds.width * scale) <= IMAGE_SIZE_TOLERANCE &&
    Math.abs(size.height - bounds.height * scale) <= IMAGE_SIZE_TOLERANCE;
}

/** A screen image starts at its shadow, not its edge, when it has one. */
function findScreenOrigin(screen: CapturedScreen, snapshot: LayerSnapshot): LayerBounds | null {
  return [snapshot.bounds, snapshot.renderBounds].find(
    (bounds): bounds is LayerBounds => bounds !== null && imageCovers(screen.imageData, bounds, screen.exportScale)
  ) || null;
}

function drawsOutside(layer: LayerSnapshot): boolean {
  const { bounds, renderBounds } = layer;
  if (bounds.width <= 0 || bounds.height <= 0) return true;
  return renderBounds !== null && (
    renderBounds.x < bounds.x - 0.5 ||
    renderBounds.y < bounds.y - 0.5 ||
    renderBounds.x + renderBounds.width > bounds.x + bounds.width + 0.5 ||
    renderBounds.y + renderBounds.height > bounds.y + bounds.height + 0.5
  );
}

function sameBytes(first: Uint8Array, second: Uint8Array): boolean {
  return first === second || (first.length === second.length && first.every((byte, index) => byte === second[index]));
}

/** Layer images by node, scale and crop, so a screen in two transitions is exported once. */
export type LayerImageCache = Map<string, Uint8Array>;

async function exportLayer(layer: LayerSnapshot, scale: number, cache: LayerImageCache) {
  // The full bounds keep the parts of a layer that its screen cuts off, but
  // they also cut off shadows, which need the render bounds.
  const useAbsoluteBounds = !drawsOutside(layer);
  const imageBounds = useAbsoluteBounds ? layer.bounds : layer.renderBounds!;
  const key = `${layer.id}|${scale}|${useAbsoluteBounds}`;
  let imageData = cache.get(key);
  if (!imageData) {
    const node: any = await figma.getNodeByIdAsync(layer.id);
    if (!node || typeof node.exportAsync !== 'function') return null;
    imageData = await node.exportAsync({
      format: 'PNG',
      constraint: { type: 'SCALE', value: scale },
      useAbsoluteBounds,
    }) as Uint8Array;
    cache.set(key, imageData);
  }
  return imageCovers(imageData, imageBounds, scale) ? { imageData, imageBounds } : null;
}

function listLayers(item: PlannedItem): Array<{ side: 'source' | 'destination'; layer: LayerSnapshot }> {
  if (item.kind === 'box') return item.children.flatMap(listLayers);
  return [
    ...(item.source ? [{ side: 'source' as const, layer: item.source }] : []),
    ...(item.destination ? [{ side: 'destination' as const, layer: item.destination }] : []),
  ].filter(({ layer }) => layer.opacity > 0);
}

export async function buildSmartAnimateScene(
  source: CapturedScreen,
  destination: CapturedScreen,
  cache: LayerImageCache = new Map()
): Promise<SmartAnimateScene | null> {
  if (!source.snapshot || !destination.snapshot) return null;
  const plan = planSmartAnimate(source.snapshot, destination.snapshot);
  const sourceOrigin = findScreenOrigin(source, source.snapshot);
  const destinationOrigin = findScreenOrigin(destination, destination.snapshot);
  if (!plan || !sourceOrigin || !destinationOrigin) return null;

  const layers = listLayers(plan);
  const pixels = { source: 0, destination: 0 };
  for (const { side, layer } of layers) {
    const area = layer.renderBounds && drawsOutside(layer) ? layer.renderBounds : layer.bounds;
    pixels[side] += area.width * area.height;
  }
  if (layers.length > MAX_LAYER_IMAGES ||
    pixels.source > MAX_LAYER_PIXELS_PER_SCREEN * sourceOrigin.width * sourceOrigin.height ||
    pixels.destination > MAX_LAYER_PIXELS_PER_SCREEN * destinationOrigin.width * destinationOrigin.height) {
    return null;
  }

  const boxSide = (layer: LayerSnapshot, origin: LayerBounds, scale: number): SceneBoxSide => ({
    bounds: toFramePixels(layer.bounds, origin, scale),
    color: layer.box!.color,
    radii: layer.box!.radii.map(radius => radius * scale) as BoxStyle['radii'],
  });

  const layerSide = async (layer: LayerSnapshot, origin: LayerBounds, scale: number): Promise<SceneLayerSide> => {
    const bounds = toFramePixels(layer.bounds, origin, scale);
    if (layer.opacity <= 0) return { bounds, imageBounds: bounds };
    const image = await exportLayer(layer, scale, cache);
    if (!image) throw new Error(`No usable image of layer ${layer.id}`);
    return { bounds, imageBounds: toFramePixels(image.imageBounds, origin, scale), imageData: image.imageData };
  };

  const build = async (item: PlannedItem): Promise<SceneItem> => {
    if (item.kind === 'box') {
      const children: SceneItem[] = [];
      for (const child of item.children) children.push(await build(child));
      return {
        kind: 'box',
        source: boxSide(item.source, sourceOrigin, source.exportScale),
        destination: boxSide(item.destination, destinationOrigin, destination.exportScale),
        clips: item.source.clips,
        children,
      };
    }

    const from = item.source && await layerSide(item.source, sourceOrigin, source.exportScale);
    const to = item.destination && await layerSide(item.destination, destinationOrigin, destination.exportScale);
    const identical = Boolean(from?.imageData && to?.imageData && sameBytes(from.imageData, to.imageData));
    // Sharing one array also halves the memory the UI needs to decode it.
    if (identical) to!.imageData = from!.imageData;
    return { kind: 'layer', source: from, destination: to, identical };
  };

  try {
    return await build(plan) as SmartAnimateScene;
  } catch (error) {
    console.warn('Smart Animate transition falls back to a crossfade:', error);
    return null;
  }
}
