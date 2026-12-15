// Export settings the UI sends with an export request.
export const EXPORT_FORMATS = ['mp4', 'webm', 'gif'] as const;

export interface ProtoVidExportSettings {
  resolution: '720p' | '1080p' | '4K';
  format: 'mp4' | 'webm' | 'gif';
  showCursor: boolean;
  licenseKey?: string;
  frameCount?: number;
  // Sent by the UI after a scan when a page has more than one connected
  // prototype route. Keeping the ID and ordered IDs separate lets us reject a
  // stale or tampered selection before any export credit is reserved.
  selectedPathId?: string;
  selectedPathFrameIds?: string[];
}
