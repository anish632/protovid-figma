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

export function normalizeLayerMotion(layer: any) {
  if (!layer) return layer;
  return {
    ...layer,
    source: layer.source ? {
      ...layer.source,
      imageData: layer.source.imageData ? toUint8Array(layer.source.imageData) : undefined,
    } : layer.source,
    destination: layer.destination ? {
      ...layer.destination,
      imageData: layer.destination.imageData ? toUint8Array(layer.destination.imageData) : undefined,
    } : layer.destination,
  };
}

export function normalizeTransitionIn(transition: any) {
  if (!transition) return null;
  return {
    ...transition,
    smartAnimateLayers: Array.isArray(transition.smartAnimateLayers)
      ? transition.smartAnimateLayers.map(normalizeLayerMotion)
      : transition.smartAnimateLayers ?? null,
  };
}
