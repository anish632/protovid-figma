import type { EntitlementResponse } from '../entitlement';
import type { ExportFormat } from '../uiModel';

export function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return count === 1 ? singular : plural;
}

export function getFormatLabel(format: ExportFormat): string {
  return format.toUpperCase();
}

export function getFormatMime(format: ExportFormat): string {
  if (format === 'webm') return 'video/webm';
  if (format === 'gif') return 'image/gif';
  return 'video/mp4';
}

export function formatAccessEnd(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function deriveEntitlementState(entitlement: EntitlementResponse | null) {
  return {
    entitlement,
    entitlementError: false,
    isPremium: entitlement?.isPaid ?? false,
  };
}

export function toUint8Array(data: any): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data);
}

/** Restores the image bytes of a Smart Animate scene after postMessage. */
export function normalizeSceneItem(item: any): any {
  if (item?.kind === 'box') return { ...item, children: item.children.map(normalizeSceneItem) };
  const normalizeSide = (side: any) =>
    side && { ...side, imageData: side.imageData ? toUint8Array(side.imageData) : undefined };
  return { ...item, source: normalizeSide(item.source), destination: normalizeSide(item.destination) };
}

export function normalizeTransitionIn(transition: any) {
  if (!transition) return null;
  return {
    ...transition,
    smartAnimateScene: transition.smartAnimateScene ? normalizeSceneItem(transition.smartAnimateScene) : null,
  };
}
