import type { TrackedEventType } from '../../backend/lib/analyticsEvents';
import { BACKEND_URL } from '../config';
import { PLUGIN_VERSION } from '../version';

export type AnalyticsPayload = {
  email?: string | null;
  eventType: TrackedEventType;
  pluginVersion?: string;
  metadata?: Record<string, string | number | boolean | null>;
};

let uiAnalyticsQueue: Promise<void> = Promise.resolve();

// Network delivery for payloads built by the sandbox's trackEvent. The UI is
// the proven network surface: main-sandbox /api/track calls were being lost.
export function sendAnalyticsEvent(payload: AnalyticsPayload): Promise<void> {
  uiAnalyticsQueue = uiAnalyticsQueue.then(async () => {
    try {
      await fetch(`${BACKEND_URL}/api/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          ...payload,
          pluginVersion: payload.pluginVersion || PLUGIN_VERSION,
        }),
      });
    } catch (_error) {
      // Product work must never be blocked by analytics delivery.
    }
  });
  return uiAnalyticsQueue;
}
