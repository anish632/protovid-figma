// What the plugin persists on this device in figma.clientStorage: the
// anonymous analytics identity, the saved account email, an in-flight
// checkout, the billing-management capability, and per-file export settings.
import { EXPORT_FORMATS, type ProtoVidExportSettings } from './exportSettings';

export const CHECKOUT_SESSION_CONFIG_VERSION = 2;
let anonymousId: string | null = null;

export interface SavedExportPreferences {
  settings: Pick<ProtoVidExportSettings, 'resolution' | 'format' | 'showCursor'>;
  selectedPathId?: string;
  selectedPathFrameIds?: string[];
  lastSuccessfulExportAt: string;
  lastSuccessfulExportId: string;
}

export interface PendingCheckout {
  /** Empty when checkout was opened before we knew the buyer's email. */
  email: string;
  /** Empty once the hosted checkout link has expired. */
  url: string;
  plan: 'monthly' | 'large_export';
  sessionId?: string;
  createdAt: string;
  checkoutConfigVersion?: number;
}

export interface BillingManagementCapability {
  token: string;
  expiresAt: string;
  // The capability can only ever be reused by the same saved account. This
  // prevents an account switch on a shared Figma installation from opening a
  // prior customer's Stripe portal.
  email: string;
}

function createAnonymousId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `pv_${Date.now().toString(36)}_${random}`;
}

export async function loadAnonymousId(): Promise<string> {
  if (anonymousId) return anonymousId;
  try {
    const stored = await figma.clientStorage.getAsync('anonymousId');
    if (typeof stored === 'string' && stored.startsWith('pv_')) {
      anonymousId = stored;
      return stored;
    }
    anonymousId = createAnonymousId();
    await figma.clientStorage.setAsync('anonymousId', anonymousId);
    return anonymousId;
  } catch (_e) {
    anonymousId = anonymousId || createAnonymousId();
    return anonymousId;
  }
}

export function getOpaqueProjectId(): string {
  const figmaWithFileKey = figma as typeof figma & { fileKey?: string };
  return figmaWithFileKey.fileKey || `page:${figma.currentPage.id}`;
}

function getExportPreferencesKey(): string {
  return `exportPreferences:${getOpaqueProjectId()}`;
}

export async function loadSavedExportPreferences(): Promise<SavedExportPreferences | null> {
  try {
    const value = await figma.clientStorage.getAsync(getExportPreferencesKey());
    if (!value || typeof value !== 'object') return null;
    const preferences = value as Partial<SavedExportPreferences>;
    if (
      !preferences.settings ||
      !['720p', '1080p', '4K'].includes(preferences.settings.resolution) ||
      !EXPORT_FORMATS.includes(preferences.settings.format as ProtoVidExportSettings['format']) ||
      typeof preferences.settings.showCursor !== 'boolean' ||
      typeof preferences.lastSuccessfulExportAt !== 'string' ||
      typeof preferences.lastSuccessfulExportId !== 'string'
    ) return null;
    return {
      settings: {
        resolution: preferences.settings.resolution as ProtoVidExportSettings['resolution'],
        format: preferences.settings.format as ProtoVidExportSettings['format'],
        showCursor: preferences.settings.showCursor,
      },
      selectedPathId: typeof preferences.selectedPathId === 'string' ? preferences.selectedPathId : undefined,
      selectedPathFrameIds: Array.isArray(preferences.selectedPathFrameIds)
        ? preferences.selectedPathFrameIds.filter((id): id is string => typeof id === 'string')
        : undefined,
      lastSuccessfulExportAt: preferences.lastSuccessfulExportAt,
      lastSuccessfulExportId: preferences.lastSuccessfulExportId,
    };
  } catch (_error) {
    return null;
  }
}

export async function saveExportPreferences(exportId: string, settings: ProtoVidExportSettings) {
  try {
    await figma.clientStorage.setAsync(getExportPreferencesKey(), {
      settings: {
        resolution: settings.resolution,
        format: settings.format,
        showCursor: settings.showCursor,
      },
      selectedPathId: settings.selectedPathId,
      selectedPathFrameIds: settings.selectedPathFrameIds,
      lastSuccessfulExportAt: new Date().toISOString(),
      lastSuccessfulExportId: exportId,
    } satisfies SavedExportPreferences);
  } catch (_error) {
    // Preferences improve repeat exports but must never block a completed export.
  }
}

// ---- Email persistence ----
export async function loadEmail(): Promise<string | null> {
  try {
    return await figma.clientStorage.getAsync('userEmail') || null;
  } catch (_e) {
    return null;
  }
}

export async function saveEmail(email: string) {
  try {
    await figma.clientStorage.setAsync('userEmail', email);
  } catch (e) {
    console.error('Failed to save email:', e);
  }
}

// Stripe checkout links stop working after 24 hours. A buyer may have paid just
// before closing the plugin, so the session stays confirmable for longer.
const CHECKOUT_LINK_MS = 24 * 60 * 60 * 1000;
const PENDING_CONFIRMATION_MS = 7 * CHECKOUT_LINK_MS;

/**
 * True when a saved checkout was started by a different account. A checkout
 * without an email belongs to whichever account was signed in, so pass
 * `previousEmail` when the account is being switched.
 */
export function isOtherAccountsCheckout(checkout: PendingCheckout, email: string, previousEmail = ''): boolean {
  const checkoutEmail = (checkout.email || previousEmail).toLowerCase().trim();
  return Boolean(checkoutEmail) && checkoutEmail !== email.toLowerCase().trim();
}

export async function loadPendingCheckout(): Promise<PendingCheckout | null> {
  try {
    const value = await figma.clientStorage.getAsync('pendingCheckout');
    if (!value || typeof value !== 'object') return null;
    const checkout = value as PendingCheckout;
    // Checkout opens without an email, so `email` is usually empty: the Stripe
    // session is what identifies the purchase.
    if (!checkout.url || !checkout.createdAt || (!checkout.email && !checkout.sessionId)) return null;
    if (checkout.checkoutConfigVersion !== CHECKOUT_SESSION_CONFIG_VERSION) {
      await figma.clientStorage.deleteAsync('pendingCheckout');
      return null;
    }
    const ageMs = Date.now() - new Date(checkout.createdAt).getTime();
    const maxAgeMs = checkout.sessionId ? PENDING_CONFIRMATION_MS : CHECKOUT_LINK_MS;
    if (!Number.isFinite(ageMs) || ageMs > maxAgeMs) {
      await figma.clientStorage.deleteAsync('pendingCheckout');
      return null;
    }
    return {
      ...checkout,
      email: checkout.email || '',
      url: ageMs > CHECKOUT_LINK_MS ? '' : checkout.url,
    };
  } catch (_e) {
    return null;
  }
}

export async function savePendingCheckout(checkout: PendingCheckout) {
  try {
    await figma.clientStorage.setAsync('pendingCheckout', checkout);
  } catch (e) {
    console.error('Failed to save pending checkout:', e);
  }
}

export async function clearPendingCheckout() {
  try {
    await figma.clientStorage.deleteAsync('pendingCheckout');
  } catch (_e) {
    // Non-critical.
  }
}

export async function loadBillingManagementCapability(): Promise<BillingManagementCapability | null> {
  try {
    const value = await figma.clientStorage.getAsync('billingManagementCapability');
    if (!value || typeof value !== 'object') return null;
    const capability = value as BillingManagementCapability;
    const expiry = new Date(capability.expiresAt).getTime();
    if (
      !capability.token ||
      !capability.expiresAt ||
      !capability.email ||
      !Number.isFinite(expiry) ||
      expiry <= Date.now()
    ) {
      await figma.clientStorage.deleteAsync('billingManagementCapability');
      return null;
    }
    return capability;
  } catch (_error) {
    return null;
  }
}

export async function saveBillingManagementCapability(capability: BillingManagementCapability) {
  try {
    await figma.clientStorage.setAsync('billingManagementCapability', capability);
  } catch (error) {
    console.error('Could not save billing management capability:', error);
  }
}

export async function clearBillingManagementCapability() {
  try {
    await figma.clientStorage.deleteAsync('billingManagementCapability');
  } catch (_error) {
    // Non-critical cleanup.
  }
}
