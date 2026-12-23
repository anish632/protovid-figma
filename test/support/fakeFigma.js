// A small stand-in for Figma's layer tree, shared by the unit tests and the
// headless Chrome check. In a browser it also renders PNG exports, drawing each
// screen in one pass so the result does not depend on the code under test.
(function (root) {
  const COLORS = { white: [1, 1, 1], red: [1, 0, 0], green: [0, 0.6, 0], blue: [0, 0, 1], black: [0, 0, 0], grey: [0.9, 0.9, 0.92] };

  function solid(color, extra = {}) {
    const [r, g, b] = COLORS[color];
    return { type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r, g, b }, ...extra };
  }

  let nextId = 1;

  // Positions are relative to the parent, as in Figma.
  function layer(type, name, x, y, width, height, props = {}, children = []) {
    const { fill, ...rest } = props;
    const node = {
      id: `n${nextId++}`, type, name, x, y, width, height,
      visible: true, opacity: 1, rotation: 0, blendMode: 'PASS_THROUGH', isMask: false,
      effects: [], strokes: [], fills: fill ? [solid(fill)] : [],
      ...rest,
    };
    if (children.length > 0 || ['FRAME', 'GROUP', 'INSTANCE', 'COMPONENT'].includes(type)) node.children = children;
    if (['FRAME', 'INSTANCE', 'COMPONENT'].includes(type) && node.clipsContent === undefined) node.clipsContent = false;
    return node;
  }

  function rotatedBounds(node, x, y) {
    const angle = Math.abs(node.rotation) * Math.PI / 180;
    const width = node.width * Math.cos(angle) + node.height * Math.sin(angle);
    const height = node.width * Math.sin(angle) + node.height * Math.cos(angle);
    // The fake rotates around the center, which keeps its arithmetic simple.
    return { x: x + (node.width - width) / 2, y: y + (node.height - height) / 2, width, height };
  }

  function place(node, offsetX, offsetY, registry, exporter) {
    const x = offsetX + node.x;
    const y = offsetY + node.y;
    node.absoluteBoundingBox = rotatedBounds(node, x, y);
    const shadow = node.effects.find(effect => effect.type === 'DROP_SHADOW');
    const grow = shadow ? shadow.radius * 2 : 0;
    const box = node.absoluteBoundingBox;
    node.absoluteRenderBounds = { x: box.x - grow, y: box.y - grow, width: box.width + grow * 2, height: box.height + grow * 2 };
    node.exportAsync = settings => exporter(node, settings);
    registry.set(node.id, node);
    for (const child of node.children || []) place(child, x, y, registry, exporter);
    return node;
  }

  /** Returns a `figma` global for the given top-level screens. */
  function createFigma(screens, exporter) {
    const registry = new Map();
    for (const screen of screens) place(screen, 0, 0, registry, exporter);
    return {
      currentPage: { children: screens, flowStartingPoints: [] },
      getNodeByIdAsync: async id => registry.get(id) || null,
      ui: { postMessage() {} },
    };
  }

  function exportedBounds(node, settings) {
    return settings.useAbsoluteBounds || node.clipsContent ? node.absoluteBoundingBox : node.absoluteRenderBounds;
  }

  /** Enough of a PNG for code that only reads its size. */
  function pngHeader(node, settings) {
    const bounds = exportedBounds(node, settings);
    const scale = settings.constraint.value;
    const data = new Uint8Array(24);
    data.set([0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(data.buffer);
    view.setUint32(16, Math.round(bounds.width * scale));
    view.setUint32(20, Math.round(bounds.height * scale));
    return data;
  }

  function newCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
  }

  // Each layer is drawn on its own canvas, then composited with its opacity,
  // blend mode and mask, the way a design tool does it.
  function paint(node, originX, originY, scale, canvasSize) {
    const canvas = newCanvas(canvasSize.width, canvasSize.height);
    const ctx = canvas.getContext('2d');
    const box = node.absoluteBoundingBox;
    ctx.setTransform(scale, 0, 0, scale, -originX * scale, -originY * scale);
    ctx.translate(box.x + box.width / 2, box.y + box.height / 2);
    ctx.rotate(-node.rotation * Math.PI / 180);
    ctx.translate(-node.width / 2, -node.height / 2);

    const outline = new Path2D();
    if (node.type === 'ELLIPSE') outline.ellipse(node.width / 2, node.height / 2, node.width / 2, node.height / 2, 0, 0, Math.PI * 2);
    else outline.roundRect(0, 0, node.width, node.height, node.cornerRadius || 0);

    const shadow = node.effects.find(effect => effect.type === 'DROP_SHADOW');
    if (shadow) { ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = shadow.radius * scale; }
    for (const fill of node.fills) {
      if (fill.type === 'SOLID') {
        ctx.fillStyle = `rgba(${[fill.color.r, fill.color.g, fill.color.b].map(value => Math.round(value * 255)).join()},${fill.opacity})`;
      } else {
        const gradient = ctx.createLinearGradient(0, 0, node.width, 0);
        gradient.addColorStop(0, '#f80'); gradient.addColorStop(1, '#08f');
        ctx.fillStyle = gradient;
      }
      ctx.fill(outline);
    }
    ctx.shadowColor = 'transparent';
    if (node.type === 'TEXT') {
      ctx.fillStyle = node.textColor || '#222';
      ctx.font = `600 ${node.height * 0.8}px Helvetica, Arial, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.fillText(node.characters || node.name, 0, node.height / 2);
    }
    if (node.strokes.length) { ctx.lineWidth = 2; ctx.strokeStyle = '#000'; ctx.save(); ctx.clip(outline); ctx.stroke(outline); ctx.restore(); }

    if (node.clipsContent) ctx.clip(outline);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    let mask = null;
    for (const child of node.children || []) {
      if (!child.visible) continue;
      let content = paint(child, originX, originY, scale, canvasSize);
      if (child.isMask) { mask = content; continue; }
      if (mask) {
        const masked = content.getContext('2d');
        masked.resetTransform();
        masked.globalCompositeOperation = 'destination-in';
        masked.drawImage(mask, 0, 0);
      }
      ctx.globalAlpha = child.opacity;
      ctx.globalCompositeOperation = child.blendMode === 'MULTIPLY' ? 'multiply' : 'source-over';
      ctx.drawImage(content, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    return canvas;
  }

  async function renderPng(node, settings) {
    const bounds = exportedBounds(node, settings);
    const scale = settings.constraint.value;
    const size = { width: bounds.width * scale, height: bounds.height * scale };
    const canvas = newCanvas(size.width, size.height);
    const ctx = canvas.getContext('2d');
    ctx.globalAlpha = node.opacity;
    ctx.drawImage(paint(node, bounds.x, bounds.y, scale, size), 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }

  const api = { layer, solid, createFigma, pngHeader, renderPng };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.fakeFigma = api;
})(globalThis);
