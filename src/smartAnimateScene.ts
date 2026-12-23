// Draws a Smart Animate transition at any point between its two screens.
import { fitWithin, type FittedRect } from './frameFit';
import type {
  LayerBounds,
  SceneBox,
  SceneItem,
  SceneLayer,
  SceneLayerSide,
  SmartAnimateScene,
} from './smartAnimateMatcher';

/** Maps pixels of an exported screen image to where that screen is drawn. */
interface ScreenMapping {
  rect: FittedRect;
  scaleX: number;
  scaleY: number;
}

export interface SceneMappings {
  source: ScreenMapping;
  destination: ScreenMapping;
}

export interface SceneAssets {
  images: Map<Uint8Array, CanvasImageSource>;
  /** Same size as the target canvas; used to blend two images of one layer. */
  scratch: CanvasRenderingContext2D;
}

interface Size {
  width: number;
  height: number;
}

function mapScreen(image: Size, box: LayerBounds): ScreenMapping {
  const fit = fitWithin(image.width, image.height, box.width, box.height);
  return {
    rect: { ...fit, x: box.x + fit.x, y: box.y + fit.y },
    scaleX: fit.width / image.width,
    scaleY: fit.height / image.height,
  };
}

export function mapScreens(source: Size, destination: Size, box: LayerBounds): SceneMappings {
  return { source: mapScreen(source, box), destination: mapScreen(destination, box) };
}

function toOutput(bounds: LayerBounds, screen: ScreenMapping): LayerBounds {
  return {
    x: screen.rect.x + bounds.x * screen.scaleX,
    y: screen.rect.y + bounds.y * screen.scaleY,
    width: bounds.width * screen.scaleX,
    height: bounds.height * screen.scaleY,
  };
}

function mix(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

function mixBounds(from: LayerBounds, to: LayerBounds, progress: number): LayerBounds {
  return {
    x: mix(from.x, to.x, progress),
    y: mix(from.y, to.y, progress),
    // Easings that overshoot must not turn a shrinking layer inside out.
    width: Math.max(0, mix(from.width, to.width, progress)),
    height: Math.max(0, mix(from.height, to.height, progress)),
  };
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export interface LayerPlacement {
  imageData: Uint8Array;
  rect: LayerBounds;
  opacity: number;
}

/** Which images of a layer to draw at `progress`, where, and how strongly. */
export function placeLayer(layer: SceneLayer, mappings: SceneMappings, progress: number): LayerPlacement[] {
  const { source, destination } = layer;
  const from = source && toOutput(source.bounds, mappings.source);
  const to = destination && toOutput(destination.bounds, mappings.destination);
  const current = from && to ? mixBounds(from, to, progress) : (from || to)!;
  const visible = clampUnit(progress);

  const place = (side: SceneLayerSide | undefined, screen: ScreenMapping, opacity: number): LayerPlacement[] => {
    if (!side || !side.imageData || opacity <= 0) return [];
    const home = toOutput(side.bounds, screen);
    const image = toOutput(side.imageBounds, screen);
    const stretchX = home.width > 0 ? current.width / home.width : 1;
    const stretchY = home.height > 0 ? current.height / home.height : 1;
    return [{
      imageData: side.imageData,
      opacity,
      rect: {
        x: current.x + (image.x - home.x) * stretchX,
        y: current.y + (image.y - home.y) * stretchY,
        width: image.width * stretchX,
        height: image.height * stretchY,
      },
    }];
  };

  // Rotation, opacity and effects are already part of the images.
  if (layer.identical) return place(source, mappings.source, 1);
  return [
    ...place(source, mappings.source, 1 - visible),
    ...place(destination, mappings.destination, visible),
  ];
}

function drawPlacement(ctx: CanvasRenderingContext2D, placement: LayerPlacement, assets: SceneAssets) {
  const image = assets.images.get(placement.imageData);
  if (!image) return;
  const { x, y, width, height } = placement.rect;
  ctx.globalAlpha = placement.opacity;
  ctx.drawImage(image, x, y, width, height);
  ctx.globalAlpha = 1;
}

function drawLayer(
  ctx: CanvasRenderingContext2D,
  layer: SceneLayer,
  mappings: SceneMappings,
  progress: number,
  assets: SceneAssets
) {
  const placements = placeLayer(layer, mappings, progress);
  if (placements.length < 2) {
    for (const placement of placements) drawPlacement(ctx, placement, assets);
    return;
  }

  // Fading one image over the other would let the background shine through
  // halfway, so add them up on their own canvas first.
  const { scratch } = assets;
  const left = Math.max(0, Math.floor(Math.min(...placements.map(({ rect }) => rect.x))));
  const top = Math.max(0, Math.floor(Math.min(...placements.map(({ rect }) => rect.y))));
  const right = Math.min(scratch.canvas.width, Math.ceil(Math.max(...placements.map(({ rect }) => rect.x + rect.width))));
  const bottom = Math.min(scratch.canvas.height, Math.ceil(Math.max(...placements.map(({ rect }) => rect.y + rect.height))));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return;

  scratch.save();
  scratch.beginPath();
  scratch.rect(left, top, width, height);
  scratch.clip();
  scratch.clearRect(left, top, width, height);
  scratch.globalCompositeOperation = 'lighter';
  for (const placement of placements) drawPlacement(scratch, placement, assets);
  scratch.restore();
  ctx.drawImage(scratch.canvas, left, top, width, height, left, top, width, height);
}

function traceBox(ctx: CanvasRenderingContext2D, rect: LayerBounds, radii: number[]) {
  ctx.beginPath();
  if (radii.every(radius => radius <= 0)) {
    ctx.rect(rect.x, rect.y, rect.width, rect.height);
    return;
  }
  const limit = Math.min(rect.width, rect.height) / 2;
  const [topLeft, topRight, bottomRight, bottomLeft] = radii.map(radius => Math.min(Math.max(0, radius), limit));
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  ctx.moveTo(rect.x + topLeft, rect.y);
  ctx.arcTo(right, rect.y, right, bottom, topRight);
  ctx.arcTo(right, bottom, rect.x, bottom, bottomRight);
  ctx.arcTo(rect.x, bottom, rect.x, rect.y, bottomLeft);
  ctx.arcTo(rect.x, rect.y, right, rect.y, topLeft);
  ctx.closePath();
}

function drawBox(
  ctx: CanvasRenderingContext2D,
  box: SceneBox,
  mappings: SceneMappings,
  progress: number,
  assets: SceneAssets
) {
  const { source, destination } = box;
  const rect = mixBounds(
    toOutput(source.bounds, mappings.source),
    toOutput(destination.bounds, mappings.destination),
    progress
  );
  const radii = source.radii.map((radius, corner) => mix(
    radius * mappings.source.scaleX,
    destination.radii[corner] * mappings.destination.scaleX,
    progress
  ));
  const visible = clampUnit(progress);
  const alpha = mix(source.color[3], destination.color[3], visible);

  ctx.save();
  traceBox(ctx, rect, radii);
  if (alpha > 0) {
    // A side without a fill has no color of its own to blend from.
    const from = source.color[3] > 0 ? source.color : destination.color;
    const to = destination.color[3] > 0 ? destination.color : source.color;
    const [red, green, blue] = [0, 1, 2].map(channel => Math.round(mix(from[channel], to[channel], visible)));
    ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${alpha})`;
    ctx.fill();
  }
  if (box.clips) ctx.clip();
  for (const child of box.children) drawItem(ctx, child, mappings, progress, assets);
  ctx.restore();
}

function drawItem(
  ctx: CanvasRenderingContext2D,
  item: SceneItem,
  mappings: SceneMappings,
  progress: number,
  assets: SceneAssets
) {
  if (item.kind === 'box') drawBox(ctx, item, mappings, progress, assets);
  else drawLayer(ctx, item, mappings, progress, assets);
}

/** Draws the transition over black, which also fills any letterbox bars. */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  scene: SmartAnimateScene,
  mappings: SceneMappings,
  progress: number,
  assets: SceneAssets
) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  const screen = mixBounds(mappings.source.rect, mappings.destination.rect, progress);
  ctx.save();
  ctx.beginPath();
  ctx.rect(screen.x, screen.y, screen.width, screen.height);
  ctx.clip();
  drawItem(ctx, scene, mappings, progress, assets);
  ctx.restore();
}

export function collectSceneImages(item: SceneItem, found: Set<Uint8Array> = new Set()): Set<Uint8Array> {
  if (item.kind === 'box') {
    for (const child of item.children) collectSceneImages(child, found);
    return found;
  }
  if (item.source?.imageData) found.add(item.source.imageData);
  if (item.destination?.imageData) found.add(item.destination.imageData);
  return found;
}

// Compared as averages of small blocks, so antialiasing that differs by a
// fraction of a pixel passes and a missing or misplaced layer does not.
const BLOCK_SIZE = 4;
const MAX_BLOCK_DIFFERENCE = 40;
const MAX_DIFFERENT_BLOCKS = 3;

/** Whether two RGBA pixel arrays of the same size show the same picture. */
export function looksSame(first: Uint8ClampedArray, second: Uint8ClampedArray, width: number, height: number): boolean {
  let different = 0;
  for (let top = 0; top < height; top += BLOCK_SIZE) {
    for (let left = 0; left < width; left += BLOCK_SIZE) {
      const bottom = Math.min(height, top + BLOCK_SIZE);
      const right = Math.min(width, left + BLOCK_SIZE);
      const sums = [0, 0, 0];
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const index = (y * width + x) * 4;
          for (let channel = 0; channel < 3; channel++) sums[channel] += first[index + channel] - second[index + channel];
        }
      }
      const pixels = (bottom - top) * (right - left);
      if (sums.some(sum => Math.abs(sum) / pixels > MAX_BLOCK_DIFFERENCE) && ++different > MAX_DIFFERENT_BLOCKS) {
        return false;
      }
    }
  }
  return true;
}
