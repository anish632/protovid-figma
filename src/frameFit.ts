export interface FittedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where a screen sits inside the video when its shape differs from the first
 * screen's: whole and centered, never stretched. A pixel of rounding in the
 * exported PNGs is not a different shape, so it fills the box.
 */
export function fitWithin(sourceWidth: number, sourceHeight: number, boxWidth: number, boxHeight: number): FittedRect {
  if (sourceWidth <= 0 || sourceHeight <= 0) return { x: 0, y: 0, width: boxWidth, height: boxHeight };
  const scale = Math.min(boxWidth / sourceWidth, boxHeight / sourceHeight);
  const width = boxWidth - sourceWidth * scale < 2 ? boxWidth : Math.round(sourceWidth * scale);
  const height = boxHeight - sourceHeight * scale < 2 ? boxHeight : Math.round(sourceHeight * scale);
  return { x: (boxWidth - width) / 2, y: (boxHeight - height) / 2, width, height };
}
