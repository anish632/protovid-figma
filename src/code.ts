// ProtoVid - Main Plugin Code (runs in Figma sandbox)
import examples from '../backend/app/guides/examples/examples.json';
import { FREE_RESOLUTION } from './planConfig';
import {
  ENTITLEMENT_VERIFICATION_ERROR,
  EntitlementResponse,
  normalizeEntitlementResponse,
} from './entitlement';
import type { ProtoVidExportSettings } from './sandbox/exportSettings';
import {
  CHECKOUT_SESSION_CONFIG_VERSION,
  loadAnonymousId,
  getOpaqueProjectId,
  loadSavedExportPreferences,
  saveExportPreferences,
  loadEmail,
  saveEmail,
  loadPendingCheckout,
  savePendingCheckout,
  clearPendingCheckout,
  isOtherAccountsCheckout,
  loadBillingManagementCapability,
  saveBillingManagementCapability,
  clearBillingManagementCapability,
} from './sandbox/clientStorage';
import {
  analyzePrototypeFlow,
  buildPrototypeGraph,
  buildPrototypePathCatalog,
  capturePrototypeFrames,
  collectPrototypeFrameSummaries,
  getCatalogFrameIds,
  getPrototypePathStartFrameIds,
  isExportableFrame,
  resolvePrototypePathForExport,
  type PrototypeFrame,
} from './sandbox/prototypeGraph';
import { buildExportEventId } from './exportAnalytics';
import { orderFramesForWalkthrough } from './uiModel';
import { BACKEND_URL } from './config';
import type { TrackedEventType } from '../backend/lib/analyticsEvents';

type AnalyticsMetadata = Record<string, unknown>;

// State
let currentSettings: ProtoVidExportSettings = {
  resolution: '720p',
  format: 'mp4',
  showCursor: true
};

import { PLUGIN_VERSION } from './version';
const SETUP_GUIDE_URL = `${BACKEND_URL}/guides/first-export`;
// Must match `relaunchButtons` in manifest.json.
const REEXPORT_COMMAND = 'reexport';
let exportInProgress = false;
let creatingExample = false;
let awaitingFrames = false;
let checkoutInProgress = false;
let currentExportCharged = false;
let currentExportCommitted = false;
let trialExpired = false;
let daysSinceFirstExport: number | null = null;
let currentEntitlement: EntitlementResponse | null = null;
let currentExportAttemptId: string | null = null;
let currentExportIsFirst = true;
let sessionAnalyticsTracked = false;

function createExportAttemptId(): string {
  return `exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

async function trackFirstOpenOnce() {
  try {
    const key = 'hasTrackedFirstOpen';
    if (await figma.clientStorage.getAsync(key)) return;
    await figma.clientStorage.setAsync(key, true);
    await trackEvent('first_open');
  } catch (_error) {
    // Degrade to a session event when client storage is unavailable. Avoid
    // writing a misleading repeated first-open event.
  }
}

async function trackFirstValueOnce(metadata: Record<string, unknown>) {
  try {
    const key = 'hasTrackedFirstValue';
    if (await figma.clientStorage.getAsync(key)) return;
    await figma.clientStorage.setAsync(key, true);
    await trackEvent('first_value_reached', metadata);
  } catch (_error) {
    // `export_completed` remains the canonical terminal event if local
    // storage is unavailable; do not over-count first value.
  }
}

async function trackOnboardingCompletedOnce(metadata: Record<string, unknown>) {
  try {
    const key = 'hasTrackedOnboardingCompleted';
    if (await figma.clientStorage.getAsync(key)) return;
    await figma.clientStorage.setAsync(key, true);
    await trackEvent('onboarding_completed', metadata);
  } catch (_error) {
    // Analytics must never block a successful export.
  }
}

/**
 * A completed Checkout session is proof that this device initiated the paid
 * purchase. Exchange it for a scoped, expiring management capability; never
 * mint a portal/cancel credential from an email address alone.
 */
async function exchangeCheckoutSessionForManagementToken(sessionId?: string, email?: string): Promise<boolean> {
  const normalizedEmail = email?.toLowerCase().trim();
  if (!sessionId || !normalizedEmail) return false;

  try {
    const response = await fetch(`${BACKEND_URL}/api/billing/management-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
    if (!response.ok) return false;

    const data = await response.json();
    if (typeof data.managementToken !== 'string' || typeof data.expiresAt !== 'string') return false;
    await saveBillingManagementCapability({
      token: data.managementToken,
      expiresAt: data.expiresAt,
      email: normalizedEmail,
    });
    return true;
  } catch (error) {
    if (isDevelopment()) console.error('Could not exchange checkout session for management token:', error);
    return false;
  }
}

// ---- Usage tracking ----
// Every plugin event, including those raised in the UI, is built here so they
// share one identity (stored anonymous ID and saved email), project ID and
// export context. The UI then delivers the payload over the network.
let analyticsQueue: Promise<void> = Promise.resolve();

interface TrackEventOptions {
  // Export-scoped events get an event_id per export so retries and duplicate
  // messages are counted once. UI interaction events (downloads, clicks) opt
  // out: repeating them within one export is real behavior.
  dedupeByExport?: boolean;
}

async function trackEvent(eventType: TrackedEventType, metadata?: AnalyticsMetadata, options: TrackEventOptions = {}) {
  const exportId = currentExportAttemptId;
  const explicitEventId = typeof metadata?.event_id === 'string' ? metadata.event_id : null;
  const retryAttempt = typeof metadata?.retry_attempt === 'number' ? metadata.retry_attempt : null;
  const eventId = explicitEventId
    || (options.dedupeByExport === false ? null : buildExportEventId(exportId, eventType, retryAttempt));
  const enrichedMetadata: AnalyticsMetadata = {
    ...(metadata || {}),
    project_id: getOpaqueProjectId(),
    ...(exportId ? { export_id: exportId } : {}),
    ...(eventId ? { event_id: eventId } : {}),
  };
  analyticsQueue = analyticsQueue.then(async () => {
    try {
      const [anon, email] = await Promise.all([loadAnonymousId(), loadEmail()]);
      const safeMetadata: Record<string, string | number | boolean | null> = {};
      for (const [key, value] of Object.entries({ ...enrichedMetadata, anonymousId: anon })) {
        if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
          safeMetadata[key] = value;
        }
      }
      // The plugin UI is already the proven network surface for pricing and
      // entitlement calls. Deliver analytics through it as well: recent Figma
      // builds completed exports while main-sandbox /api/track calls vanished.
      figma.ui.postMessage({
        type: 'analytics-event',
        data: {
          email,
          eventType,
          pluginVersion: PLUGIN_VERSION,
          metadata: safeMetadata,
        }
      });
    } catch (e) {
      console.error('Tracking error:', e);
    }
  });

  return analyticsQueue;
}

function getFrameCountBucket(frameCount: number): '0' | '1' | '2-3' | '4-10' | '10+' {
  if (frameCount <= 0) return '0';
  if (frameCount === 1) return '1';
  if (frameCount <= 3) return '2-3';
  if (frameCount <= 10) return '4-10';
  return '10+';
}

function isDevelopment(): boolean {
  return BACKEND_URL.includes('localhost') || PLUGIN_VERSION.includes('dev');
}

function getEntitlementRequestBody(email: string | null, userId: string) {
  return email ? { email, userId } : { userId };
}

function logEntitlement(entitlement: EntitlementResponse) {
  if (!isDevelopment()) return;
  console.log('[ProtoVid entitlement]', {
    appVersion: PLUGIN_VERSION,
    environment: 'figma-plugin',
    userId: entitlement.userId,
    billingPeriodKey: entitlement.billingPeriodKey,
    subscriptionStatus: entitlement.subscriptionStatus,
    isPaid: entitlement.isPaid,
    freeTierExperimentId: entitlement.freeTierExperimentId,
    freeExportsLimit: entitlement.freeExportsLimit,
    freeExportsUsed: entitlement.freeExportsUsed,
    freeExportsRemaining: entitlement.freeExportsRemaining,
    watermarkRequired: entitlement.watermarkRequired,
    canExport: entitlement.canExport,
    upgradeRequired: entitlement.upgradeRequired,
    source: 'backend',
  });
}

// ---- Server-side entitlement check ----
async function loadEntitlement(email: string | null): Promise<EntitlementResponse> {
  const userId = await loadAnonymousId();
  const response = await fetch(`${BACKEND_URL}/api/exports/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(getEntitlementRequestBody(email, userId))
  });

  if (!response.ok) {
    throw new Error(ENTITLEMENT_VERIFICATION_ERROR);
  }

  const entitlement = normalizeEntitlementResponse(await response.json());
  if (!entitlement) {
    throw new Error(ENTITLEMENT_VERIFICATION_ERROR);
  }

  currentEntitlement = entitlement;
  logEntitlement(entitlement);
  return entitlement;
}

async function incrementServerExports(email: string | null): Promise<EntitlementResponse> {
  const userId = await loadAnonymousId();
  const response = await fetch(`${BACKEND_URL}/api/exports/increment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(getEntitlementRequestBody(email, userId))
  });

  if (!response.ok) {
    throw new Error(ENTITLEMENT_VERIFICATION_ERROR);
  }

  const entitlement = normalizeEntitlementResponse(await response.json());
  if (!entitlement) {
    throw new Error(ENTITLEMENT_VERIFICATION_ERROR);
  }

  currentEntitlement = entitlement;
  logEntitlement(entitlement);
  return entitlement;
}

async function reserveFreeExport(_email: string | null) {
  currentExportCharged = true;
}

async function rollbackFreeExport() {
  if (!currentExportCharged || currentExportCommitted) return;
  currentExportCharged = false;
}

async function commitFreeExport(email: string | null) {
  if (currentExportCommitted) return;
  const entitlement = await incrementServerExports(email);
  currentExportCommitted = true;
  figma.ui.postMessage({
    type: 'export-count-updated',
    data: { entitlement }
  });
}

// Initialize plugin
figma.showUI(__html__, { width: 400, height: 720, themeColors: true });

// Warm the stable actor identity. Session events are emitted after the UI's
// init message so its analytics listener is ready to receive them.
loadAnonymousId();

// Top-level frames the designer already drew but has not wired into a prototype.
// These are the raw material for a one-click "connect and export" so a first
// export uses the user's real screens instead of a throwaway canned example.
function getUnconnectedTopLevelFrames(): FrameNode[] {
  return figma.currentPage.children
    .filter((node): node is FrameNode => node.type === 'FRAME')
    .filter(frame => !Array.isArray(frame.reactions) || frame.reactions.length === 0);
}

// Pages often hold drafts and components beside the real flow, so two or more
// selected frames narrow the walkthrough to just those.
function getConnectableFrames(): { frames: FrameNode[]; fromSelection: boolean } {
  const all = getUnconnectedTopLevelFrames();
  const selectedIds = new Set(figma.currentPage.selection.map(node => node.id));
  const selected = all.filter(frame => selectedIds.has(frame.id));
  const fromSelection = selected.length >= 2;
  return { frames: orderFramesForWalkthrough(fromSelection ? selected : all), fromSelection };
}

function describeConnectableFrames(hasPrototype: boolean) {
  awaitingFrames = !hasPrototype;
  if (hasPrototype) return { unconnectedFrameCount: 0, connectSelection: false };
  const { frames, fromSelection } = getConnectableFrames();
  return { unconnectedFrameCount: frames.length, connectSelection: fromSelection };
}

figma.on('selectionchange', () => {
  if (!awaitingFrames) return;
  figma.ui.postMessage({ type: 'connectable-frames', data: describeConnectableFrames(false) });
});

// The scan only covers one page. The UI decides whether to rescan, so a
// finished export is never replaced by a page switch.
figma.on('currentpagechange', () => {
  if (creatingExample) return;
  figma.ui.postMessage({ type: 'page-changed' });
});

// Puts a "Re-export walkthrough" button in Figma's right-hand panel, on the page
// and on the first frame of the exported path.
async function addReexportButton(settings: ProtoVidExportSettings) {
  try {
    const startFrameId = settings.selectedPathFrameIds?.[0];
    const startFrame = startFrameId ? await figma.getNodeByIdAsync(startFrameId) : null;
    if (!startFrame || !isExportableFrame(startFrame)) return;
    const relaunchData = { [REEXPORT_COMMAND]: `Last export: ${settings.resolution} ${settings.format.toUpperCase()}` };
    (startFrame as FrameNode | ComponentNode | ComponentSetNode).setRelaunchData(relaunchData);
    let parent: BaseNode | null = startFrame.parent;
    while (parent && parent.type !== 'PAGE') parent = parent.parent;
    if (parent?.type === 'PAGE') parent.setRelaunchData(relaunchData);
  } catch (_error) {
    // View-only files reject the write. The export itself already succeeded.
  }
}

// Wire the designer's existing frames in reading order so a disconnected page can
// reach a first export without teaching Figma prototyping. Re-scans afterwards
// so the normal connected-path flow takes over.
async function handleConnectExistingFrames() {
  const { frames, fromSelection } = getConnectableFrames();
  if (frames.length < 2) {
    trackEvent('setup_autoconnect_skipped', { frameCount: frames.length });
    await handleScanPrototype();
    return;
  }
  for (let index = 0; index < frames.length - 1; index++) {
    await frames[index].setReactionsAsync([{
      trigger: { type: 'ON_CLICK' },
      actions: [{ type: 'NODE', destinationId: frames[index + 1].id, navigation: 'NAVIGATE',
        transition: { type: 'DISSOLVE', duration: 0.3, easing: { type: 'EASE_IN_AND_OUT' } }, preserveScrollPosition: false }],
    }]);
  }
  figma.currentPage.selection = [frames[0]];
  figma.viewport.scrollAndZoomIntoView(frames);
  // One undo step removes every connection.
  figma.commitUndo();
  figma.notify(`Connected ${frames.length} frames. Undo in Figma to remove the connections.`);
  trackEvent('setup_frames_autoconnected', { frameCount: frames.length, from_selection: fromSelection });
  await handleScanPrototype();
}

// Explicitly requested from the empty state; keep the user's existing page intact.
async function handleCreateExamplePrototype(slug?: string, source = 'example_picker') {
  const example = examples.find(item => item.slug === slug) || examples[0];
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  const page = figma.createPage();
  page.name = `ProtoVid — ${example.project}`;
  await figma.setCurrentPageAsync(page);
  const frames = example.frames.map((screen, index) => {
    const frame = figma.createFrame();
    frame.name = screen.name;
    frame.resize(1280, 720);
    frame.x = index * 1400;
    frame.fills = [{ type: 'SOLID', color: { r: 0.05, g: 0.09, b: 0.08 } }];
    const title = figma.createText();
    title.fontName = { family: 'Inter', style: 'Regular' };
    title.characters = screen.title;
    title.fontSize = 48;
    title.fills = [{ type: 'SOLID', color: { r: 0.9, g: 0.96, b: 0.92 } }];
    frame.appendChild(title);
    title.x = 64; title.y = 168;
    const body = figma.createText();
    body.fontName = { family: 'Inter', style: 'Regular' };
    body.characters = screen.body;
    body.fontSize = 28;
    body.fills = [{ type: 'SOLID', color: { r: 0.65, g: 0.8, b: 0.7 } }];
    frame.appendChild(body);
    body.x = 64; body.y = 252;
    const button = figma.createRectangle();
    button.name = screen.button; button.resize(360, 64); button.cornerRadius = 8;
    button.fills = [{ type: 'SOLID', color: { r: 0.25, g: 0.8, b: 0.5 } }];
    frame.appendChild(button); button.x = 64; button.y = 520;
    const caption = figma.createText();
    caption.fontName = { family: 'Inter', style: 'Regular' };
    caption.characters = screen.button; caption.fontSize = 24;
    frame.appendChild(caption); caption.x = 84; caption.y = 536;
    return frame;
  });
  for (let index = 0; index < frames.length - 1; index++) {
    await frames[index].setReactionsAsync([{
      trigger: { type: 'ON_CLICK' },
      actions: [{ type: 'NODE', destinationId: frames[index + 1].id, navigation: 'NAVIGATE',
        transition: { type: 'DISSOLVE', duration: 0.3, easing: { type: 'EASE_IN_AND_OUT' } }, preserveScrollPosition: false }],
    }]);
  }
  page.selection = [frames[0]];
  figma.viewport.scrollAndZoomIntoView(frames);
  trackEvent('setup_example_created', { source, example: example.slug, frameCount: frames.length });
  await handleScanPrototype();
}

// Message handler
figma.ui.onmessage = async (msg: { type: string; data?: any }) => {
  try {
    switch (msg.type) {
      case 'init':
        await handleInit();
        break;

      case 'scan-prototype':
        await handleScanPrototype();
        break;

      case 'create-example-prototype':
        creatingExample = true;
        try {
          await handleCreateExamplePrototype(msg.data?.slug, msg.data?.source);
        } finally {
          creatingExample = false;
        }
        break;

      case 'connect-existing-frames':
        await handleConnectExistingFrames();
        break;

      case 'open-setup-guide':
        trackEvent('setup_guide_opened', { source: 'empty_state' });
        figma.openExternal(SETUP_GUIDE_URL);
        break;

      case 'export-video':
        await handleExportVideo(msg.data as ProtoVidExportSettings);
        break;

      case 'validate-license':
        await handleValidateLicense(msg.data.licenseKey, msg.data.confirmed === true, msg.data.sessionId);
        break;

      case 'clear-pending-checkout': {
        const pending = await loadPendingCheckout();
        if (pending?.sessionId === msg.data.sessionId) await clearPendingCheckout();
        break;
      }

      case 'cancel':
        figma.closePlugin();
        break;

      case 'encoding-complete':
        await handleEncodingComplete(
          msg.data?.isPremium ?? false,
          msg.data?.usedSafeRetry === true,
          msg.data || {}
        );
        break;

      case 'encoding-failed':
        await rollbackFreeExport();
        exportInProgress = false;
        trackEvent('export_failed', {
          attempt_id: msg.data?.exportAttemptId || currentExportAttemptId,
          reason: msg.data?.source === 'backend-transcode' ? 'backend_transcode_failed' :
                  msg.data?.source === 'browser-encode' ? 'browser_encode_failed' :
                  'unknown',
          source: msg.data?.source || 'unknown',
          frameCount: msg.data?.frameCount,
          backend_error_type: msg.data?.backendErrorType || null,
          input_size_mb: msg.data?.inputSizeMB || null,
          backend_frame_count: msg.data?.backendFrameCount || null,
          backend_resolution: msg.data?.backendResolution || null,
          // Safe retry context
          first_error_source: msg.data?.firstErrorSource || null,
          safe_retry_used: msg.data?.safeRetryUsed || null
        });
        currentExportAttemptId = null;
        break;

      case 'open-checkout':
        await handleOpenCheckout(msg.data.email, msg.data.plan, {
          pricingVariant: msg.data.pricingVariant,
          priceLabel: msg.data.priceLabel,
          amountCents: msg.data.amountCents,
          source: msg.data.source,
          offerExperimentId: msg.data.offerExperimentId,
          offerExperimentVariant: msg.data.offerExperimentVariant,
          primaryOffer: msg.data.primaryOffer,
          frameCount: msg.data.frameCount
        });
        break;

      case 'resume-checkout':
        await handleResumeCheckout(msg.data?.url, msg.data?.email, msg.data?.plan);
        break;

      case 'open-billing-portal':
        await handleOpenBillingPortal();
        break;

      case 'open-community-listing':
        await handleOpenCommunityListing();
        break;

      case 'save-email':
        await handleSaveEmail(msg.data.email, msg.data.source);
        break;

      case 'track-event':
        await trackEvent(msg.data.eventType as TrackedEventType, msg.data.metadata, {
          dedupeByExport: msg.data.dedupeByExport === true,
        });
        break;

      default:
        console.log('Unknown message type:', msg.type);
    }
  } catch (error) {
    if (msg.type === 'export-video') {
      await rollbackFreeExport();
      exportInProgress = false;
      currentExportCharged = false;
      currentExportCommitted = false;
      currentExportAttemptId = null;
    }
    figma.ui.postMessage({
      type: 'error',
      data: { message: error instanceof Error ? error.message : String(error) }
    });
  }
};

// Handle email save from email gate
async function handleSaveEmail(email: string, source = 'account') {
  const normalized = email.toLowerCase().trim();
  const previousEmail = (await loadEmail())?.toLowerCase().trim();
  const pendingCheckout = await loadPendingCheckout();
  const pendingCheckoutMatchesAccount = pendingCheckout?.email.toLowerCase().trim() === normalized;

  if (previousEmail && previousEmail !== normalized) {
    await clearBillingManagementCapability();
  }
  let pendingCheckoutCleared = false;
  if (pendingCheckout && isOtherAccountsCheckout(pendingCheckout, normalized, previousEmail)) {
    await clearPendingCheckout();
    pendingCheckoutCleared = true;
  }

  await saveEmail(normalized);
  if (previousEmail !== normalized) {
    trackEvent('email_captured', { source });
  }
  if (!previousEmail && source !== 'post_export_success') {
    await trackOnboardingCompletedOnce({ source: 'email_captured' });
  }

  const entitlement = await loadEntitlement(normalized);
  if (entitlement.isPaid && pendingCheckout && !pendingCheckoutCleared) {
    if (pendingCheckoutMatchesAccount) {
      await exchangeCheckoutSessionForManagementToken(pendingCheckout.sessionId, normalized);
    }
    // Access is already restored. Confirming an email-less checkout later could
    // switch this installation to somebody else's account.
    await clearPendingCheckout();
    pendingCheckoutCleared = true;
  }

  figma.ui.postMessage({
    type: 'email-saved',
    data: {
      email: normalized,
      entitlement,
      pendingCheckoutCleared,
      trialExpired: false,
      daysSinceFirstExport
    }
  });
}

// Initialize plugin state
async function handleInit() {
  await loadAnonymousId();
  if (!sessionAnalyticsTracked) {
    sessionAnalyticsTracked = true;
    await trackEvent('plugin_load');
    await trackEvent('plugin_opened', {
      launch_source: figma.command === REEXPORT_COMMAND ? 'relaunch_button' : 'plugin_menu',
    });
    await trackEvent('session_opened');
    await trackFirstOpenOnce();
  }
  const savedExportPreferences = await loadSavedExportPreferences();
  const savedEmail = await loadEmail();
  const pendingCheckout = await loadPendingCheckout();
  const pendingCheckoutMatchesSavedAccount = Boolean(
    savedEmail && pendingCheckout?.email.toLowerCase().trim() === savedEmail.toLowerCase().trim()
  );
  const pendingCheckoutIsOtherAccounts = Boolean(
    savedEmail && pendingCheckout && isOtherAccountsCheckout(pendingCheckout, savedEmail)
  );
  if (pendingCheckoutIsOtherAccounts) {
    await clearPendingCheckout();
  }

  // Build a catalog up front so a branching page can be presented as explicit
  // valid routes rather than an arbitrary breadth-first frame sequence.
  const graph = await buildPrototypeGraph();
  const startFrameIds = await getPrototypePathStartFrameIds(graph);
  const unlabelledCatalog = await buildPrototypePathCatalog(graph, new Map<string, string>(), startFrameIds);
  const detectedFrameIds = getCatalogFrameIds(graph, unlabelledCatalog);
  const { frames: detectedFrames, frameNames } = await collectPrototypeFrameSummaries(detectedFrameIds);
  const pathCatalog = await buildPrototypePathCatalog(graph, frameNames, startFrameIds);
  const detectedFrameCount = detectedFrames.length;
  const hasPrototype = detectedFrameCount > 0;
  const hasTransitions = Array.from(graph.transitions.values()).some(destinations => destinations.size > 0);
  const flow = analyzePrototypeFlow(detectedFrames, hasTransitions, pathCatalog);

  if (!savedEmail) {
    trackEvent('onboarding_started', {
      hasPrototype,
      frameCount: detectedFrameCount,
      pathCount: pathCatalog.paths.length
    });
  }
  if (hasPrototype) {
    trackEvent('prototype_detected', {
      frameCount: detectedFrameCount,
      pathCount: pathCatalog.paths.length,
      pathSelectionRequired: pathCatalog.pathSelectionRequired,
    });
    trackEvent('prototype_frames_detected', {
      frame_count_bucket: getFrameCountBucket(detectedFrameCount)
    });
    trackEvent('first_action_completed', {
      action: 'prototype_detected',
      frameCount: detectedFrameCount
    });
    trackEvent('export_setup_viewed', {
      frameCount: detectedFrameCount,
      pathCount: pathCatalog.paths.length,
      pathSelectionRequired: pathCatalog.pathSelectionRequired,
      freeLimit: currentEntitlement?.freeExportsLimit ?? null
    });
    trackEvent('export_settings_viewed', {
      frameCount: detectedFrameCount,
      source: 'initial_detection',
    });

    // Usage-based upsell triggers
    if (detectedFrameCount >= 10) {
      trackEvent('power_user_detected', {
        frameCount: detectedFrameCount,
        complexity: 'high'
      });
    } else if (detectedFrameCount >= 5) {
      trackEvent('moderate_user_detected', {
        frameCount: detectedFrameCount,
        complexity: 'medium'
      });
    }
  }

  let entitlement: EntitlementResponse | null = null;
  let entitlementError = false;
  try {
    entitlement = await loadEntitlement(savedEmail);
    if (entitlement?.isPaid && pendingCheckoutMatchesSavedAccount) {
      await exchangeCheckoutSessionForManagementToken(pendingCheckout?.sessionId, savedEmail || undefined);
      await clearPendingCheckout();
    }
  } catch (error) {
    entitlementError = true;
    if (isDevelopment()) {
      console.error('Entitlement check failed:', error);
    }
  }

  figma.ui.postMessage({
    type: 'init-complete',
    data: {
      hasPrototype,
      frameCount: detectedFrameCount,
      ...describeConnectableFrames(hasPrototype),
      paths: pathCatalog.paths,
      pathSelectionRequired: pathCatalog.pathSelectionRequired,
      defaultPathId: pathCatalog.defaultPathId,
      pathEnumerationTruncated: pathCatalog.pathEnumerationTruncated,
      flow,
      anonymousId: await loadAnonymousId(),
      savedEmail,
      savedExportPreferences,
      projectId: getOpaqueProjectId(),
      pendingCheckout: entitlement?.isPaid || pendingCheckoutIsOtherAccounts ? null : pendingCheckout,
      entitlement,
      entitlementError,
      trialExpired: false,
      daysSinceFirstExport
    }
  });
}

// Scan for prototype flows
async function handleScanPrototype() {
  const graph = await buildPrototypeGraph();
  const startFrameIds = await getPrototypePathStartFrameIds(graph);
  const unlabelledCatalog = await buildPrototypePathCatalog(
    graph,
    new Map<string, string>(),
    startFrameIds
  );
  const { frames, frameNames } = await collectPrototypeFrameSummaries(
    getCatalogFrameIds(graph, unlabelledCatalog)
  );
  const pathCatalog = await buildPrototypePathCatalog(graph, frameNames, startFrameIds);

  const hasTransitions = Array.from(graph.transitions.values()).some(dests => dests.size > 0);
  const flow = analyzePrototypeFlow(frames, hasTransitions, pathCatalog);
  if (frames.length > 0) {
    trackEvent('prototype_detected', {
      frameCount: frames.length,
      pathCount: pathCatalog.paths.length,
      pathSelectionRequired: pathCatalog.pathSelectionRequired,
      source: 'manual_scan'
    });
    trackEvent('prototype_frames_detected', {
      frame_count_bucket: getFrameCountBucket(frames.length),
      source: 'manual_scan'
    });
    trackEvent('export_setup_viewed', {
      frameCount: frames.length,
      pathCount: pathCatalog.paths.length,
      pathSelectionRequired: pathCatalog.pathSelectionRequired,
      source: 'manual_scan',
      freeLimit: currentEntitlement?.freeExportsLimit ?? null
    });
    trackEvent('export_settings_viewed', {
      frameCount: frames.length,
      source: 'manual_scan',
    });

    // Usage-based upsell triggers for manual scan
    if (frames.length >= 10) {
      trackEvent('power_user_detected', {
        frameCount: frames.length,
        complexity: 'high',
        source: 'manual_scan'
      });
    } else if (frames.length >= 5) {
      trackEvent('moderate_user_detected', {
        frameCount: frames.length,
        complexity: 'medium',
        source: 'manual_scan'
      });
    }
  }

  figma.ui.postMessage({
    type: 'scan-complete',
    data: {
      frames,
      flow,
      ...describeConnectableFrames(frames.length > 0),
      paths: pathCatalog.paths,
      pathSelectionRequired: pathCatalog.pathSelectionRequired,
      defaultPathId: pathCatalog.defaultPathId,
      pathEnumerationTruncated: pathCatalog.pathEnumerationTruncated,
    }
  });
}

// Main export function
async function handleExportVideo(settings: ProtoVidExportSettings) {
  if (exportInProgress) {
    figma.ui.postMessage({
      type: 'error',
      data: { message: 'An export is already in progress. Please wait for it to finish.' }
    });
    return;
  }

  exportInProgress = true;
  currentExportCharged = false;
  currentExportCommitted = false;
  currentSettings = settings;
  const exportAttemptId = createExportAttemptId();
  currentExportAttemptId = exportAttemptId;
  currentExportIsFirst = !(await loadSavedExportPreferences());
  figma.ui.postMessage({
    type: 'export-context',
    data: { exportId: exportAttemptId, firstExport: currentExportIsFirst },
  });
  const finishWithoutEncoding = () => {
    exportInProgress = false;
    currentExportCharged = false;
    currentExportCommitted = false;
    currentExportAttemptId = null;
  };

  figma.ui.postMessage({
    type: 'progress',
    data: { stage: 'analyzing', percent: 5 }
  });

  // Rebuild the graph at export time. A scan may be stale if the designer has
  // edited reactions while the plugin was open, and the UI is never trusted to
  // provide an arbitrary frame order.
  const pathResolution = await resolvePrototypePathForExport(settings);
  if (!('path' in pathResolution)) {
    const { catalog, errorMessage, requiresSelection } = pathResolution;
    trackEvent('export_blocked', {
      reason: requiresSelection ? 'path_selection_required' : 'prototype_path_unavailable',
      pathCount: catalog.paths.length,
      pathEnumerationTruncated: catalog.pathEnumerationTruncated,
    });
    if (requiresSelection) {
      figma.ui.postMessage({
        type: 'path-selection-required',
        data: {
          message: errorMessage,
          paths: catalog.paths,
          pathSelectionRequired: true,
          defaultPathId: catalog.defaultPathId,
          pathEnumerationTruncated: catalog.pathEnumerationTruncated,
        }
      });
    }
    figma.ui.postMessage({ type: 'error', data: { message: errorMessage } });
    finishWithoutEncoding();
    return;
  }

  const { graph, path: selectedPath, selectionSource } = pathResolution;
  const exportSettings: ProtoVidExportSettings = {
    ...settings,
    selectedPathId: selectedPath.id,
    selectedPathFrameIds: [...selectedPath.frameIds],
    // The actual export path, not the all-graph count shown before a branch is
    // chosen, is the number that should drive progress and analytics.
    frameCount: selectedPath.frameCount,
  };
  currentSettings = exportSettings;
  trackEvent('prototype_path_selected', {
    attempt_id: exportAttemptId,
    export_id: exportAttemptId,
    pathFrameCount: selectedPath.frameCount,
    selectionSource,
    source: 'export_validation',
    preflightStatus: selectedPath.preflight.status,
  });

  const email = await loadEmail();

  // Track export attempt
  trackEvent('export_started', {
    attempt_id: exportAttemptId,
    export_id: exportAttemptId,
    project_id: getOpaqueProjectId(),
    resolution: exportSettings.resolution,
    hasLicense: !!email,
    frameCount: selectedPath.frameCount,
    pathFrameCount: selectedPath.frameCount,
    selectionSource,
    first_export: currentExportIsFirst,
    freeLimit: currentEntitlement?.freeExportsLimit ?? null,
    free_tier_experiment_id: currentEntitlement?.freeTierExperimentId ?? null,
  });
  trackEvent('export', {
    attempt_id: exportAttemptId,
    export_id: exportAttemptId,
    resolution: exportSettings.resolution,
    hasLicense: !!email,
    frameCount: selectedPath.frameCount,
    pathFrameCount: selectedPath.frameCount,
    selectionSource,
  });

  let entitlement: EntitlementResponse;
  try {
    entitlement = await loadEntitlement(email);
  } catch (error) {
    if (isDevelopment()) {
      console.error('Entitlement check failed:', error);
    }
    trackEvent('entitlement_error', {
      stage: 'pre_export_check',
      reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown',
    });
    figma.ui.postMessage({
      type: 'entitlement-error',
      data: { message: ENTITLEMENT_VERIFICATION_ERROR }
    });
    finishWithoutEncoding();
    return;
  }

  const isPremium = entitlement.isPaid;

  if (!isPremium) {
    if (!entitlement.canExport) {
      const reason = 'free_limit';
      trackEvent('export_blocked', {
        reason,
        exportCount: entitlement.freeExportsUsed,
        freeLimit: entitlement.freeExportsLimit,
        free_tier_experiment_id: entitlement.freeTierExperimentId ?? null,
        daysSinceFirstExport
      });
      trackEvent('paywall_viewed', {
        reason: 'free_limit_hit',
        trigger: 'free_limit_reached',
        exportCount: entitlement.freeExportsUsed,
        freeLimit: entitlement.freeExportsLimit,
        free_tier_experiment_id: entitlement.freeTierExperimentId ?? null,
        daysSinceFirstExport
      });
      figma.ui.postMessage({
        type: 'free-limit-reached',
        data: {
          entitlement,
          trialExpired: false,
          daysSinceFirstExport,
          message: 'Free exports used this month. Upgrade to keep exporting videos today.'
        }
      });
      finishWithoutEncoding();
      return;
    }

    if (exportSettings.resolution !== FREE_RESOLUTION) {
      trackEvent('export_blocked', {
        reason: 'premium_resolution',
        resolution: exportSettings.resolution,
        pathFrameCount: selectedPath.frameCount,
      });
      figma.ui.postMessage({
        type: 'error',
        data: { message: 'HD/4K export requires Studio or Project Pass. Please upgrade or select 720p.' }
      });
      finishWithoutEncoding();
      return;
    }
  }

  // Capture only the validated, ordered path. The old breadth-first traversal
  // could emit sibling frames beside one another even when no prototype edge
  // connected them.
  figma.ui.postMessage({
    type: 'progress',
    data: { stage: 'capturing', percent: 20 }
  });

  let capturedFrames: PrototypeFrame[];
  try {
    capturedFrames = await capturePrototypeFrames(selectedPath.frameIds, exportSettings, graph);
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : 'Unable to capture the selected prototype path. Please try again.';
    trackEvent('export_failed', {
      attempt_id: currentExportAttemptId,
      reason: 'frame_capture_failed',
      pathFrameCount: selectedPath.frameCount,
    });
    figma.ui.postMessage({ type: 'error', data: { message } });
    finishWithoutEncoding();
    return;
  }

  if (capturedFrames.length === 0) {
    figma.ui.postMessage({
      type: 'error',
      data: { message: 'No frames could be captured. Check that your prototype frames have visible content.' }
    });
    finishWithoutEncoding();
    return;
  }

  if (!isPremium && !currentExportCharged) {
    await reserveFreeExport(email);
  }

  // Send captured frames to UI for client-side video encoding
  figma.ui.postMessage({
    type: 'encode-frames',
      data: {
        frames: capturedFrames,
        settings: exportSettings,
        isPremium,
        selectedPath,
        exportAttemptId,
        anonymousId: await loadAnonymousId(),
      }
  });
}

// Validate license (email-based — checks Stripe subscription)
// `confirmed` means the UI already had this payment confirmed by the backend, so
// a failed lookup here must not take the access away again. `confirmedSessionId`
// is the Stripe session that proved it.
async function handleValidateLicense(licenseKey: string, confirmed = false, confirmedSessionId = '') {
  const isValid = await validateLicense(licenseKey) || confirmed;
  trackEvent('license_validate', { isValid });
  const entitlement = isValid
    ? await loadEntitlement(licenseKey.toLowerCase().trim()).catch(() => confirmed ? null : currentEntitlement)
    : currentEntitlement;

  if (entitlement?.isPaid ?? isValid) {
    // Anonymous checkout means no email was stored before payment. Persist the
    // confirmed buyer's email (the license key is their email) so their access
    // survives across sessions.
    const licenseEmail = licenseKey.toLowerCase().trim();
    if (licenseEmail.includes('@')) {
      await saveEmail(licenseEmail);
    }
    const savedEmail = await loadEmail();
    const pendingCheckout = await loadPendingCheckout();
    if (pendingCheckout) {
      // An email-less checkout belongs to this buyer only if its own session is
      // the one that was confirmed.
      const isBuyersCheckout = pendingCheckout.email
        ? !isOtherAccountsCheckout(pendingCheckout, savedEmail || '')
        : Boolean(confirmedSessionId) && pendingCheckout.sessionId === confirmedSessionId;
      if (savedEmail && isBuyersCheckout) {
        await exchangeCheckoutSessionForManagementToken(pendingCheckout.sessionId, savedEmail);
      }
      await clearPendingCheckout();
    }
  }

  figma.ui.postMessage({
    type: 'license-validated',
    data: { isValid, licenseKey, entitlement }
  });
}

async function handleOpenCheckout(email: string, plan?: string, pricingMetadata: Record<string, unknown> = {}) {
  if (checkoutInProgress) return;
  checkoutInProgress = true;
  try {
    const selectedPlan = plan === 'large_export' ? 'large_export' : 'monthly';
    // Email is optional now — the plugin opens checkout without it and Stripe's
    // hosted page collects it. We only reconcile local account state when the
    // buyer already has an email on file.
    const normalizedEmail = (email || '').toLowerCase().trim();
    const previousEmail = (await loadEmail())?.toLowerCase().trim();
    if (normalizedEmail && previousEmail && previousEmail !== normalizedEmail) {
      await clearBillingManagementCapability();
      await clearPendingCheckout();
    }
    trackEvent('checkout_start', { plan: selectedPlan, ...pricingMetadata });
    trackEvent('checkout_started', { plan: selectedPlan, ...pricingMetadata });

    if (normalizedEmail) {
      await saveEmail(normalizedEmail);
      if (previousEmail !== normalizedEmail) {
        trackEvent('email_captured', { source: 'checkout' });
        if (!previousEmail) await trackOnboardingCompletedOnce({ source: 'checkout' });
      }
    }

    const anonymousIdForCheckout = await loadAnonymousId();
    const response = await fetch(`${BACKEND_URL}/api/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: normalizedEmail || null,
        plan: selectedPlan,
        anonymousId: anonymousIdForCheckout,
        offerExperimentId: pricingMetadata.offerExperimentId,
        offerExperimentVariant: pricingMetadata.offerExperimentVariant,
        primaryOffer: pricingMetadata.primaryOffer,
      })
    });

    if (response.ok) {
      const data = await response.json();
      if (data.url) {
        const sessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;
        await savePendingCheckout({
          email: normalizedEmail,
          url: data.url,
          plan: selectedPlan,
          sessionId,
          createdAt: new Date().toISOString(),
          checkoutConfigVersion: CHECKOUT_SESSION_CONFIG_VERSION,
        });
        const checkoutMetadata = {
          plan: selectedPlan,
          pricingVariant: data.pricingVariant || pricingMetadata.pricingVariant,
          priceLabel: data.priceLabel || pricingMetadata.priceLabel,
          amountCents: data.amountCents || pricingMetadata.amountCents,
          stripe_checkout_session_id: sessionId || null,
          offerType: data.offerType || null,
          source: pricingMetadata.source || null,
          offer_experiment_id: pricingMetadata.offerExperimentId || null,
          offer_experiment_variant: pricingMetadata.offerExperimentVariant || null,
          primary_offer: pricingMetadata.primaryOffer || null,
          frameCount: pricingMetadata.frameCount || null
        };
        trackEvent('checkout_open_attempted', checkoutMetadata);
        try {
          figma.openExternal(data.url);
          trackEvent('checkout_opened', checkoutMetadata);
        } catch (error) {
          trackEvent('checkout_open_failed', {
            ...checkoutMetadata,
            reason: error instanceof Error ? error.message.slice(0, 120) : 'open_external_failed',
          });
          throw error;
        }
        figma.notify('Opening checkout... We\'ll detect your payment automatically.');
        figma.ui.postMessage({
          type: 'checkout-opened',
          data: {
            email: normalizedEmail,
            url: data.url,
            plan: selectedPlan,
            sessionId,
          }
        });
      } else {
        trackEvent('checkout_error', {
          plan: selectedPlan,
          reason: 'missing_url'
        });
        figma.notify('Failed to create checkout session. Please try again.');
        figma.ui.postMessage({
          type: 'error',
          data: { message: 'Checkout could not be opened. Please try again.' }
        });
      }
    } else {
      const error = await response.json();
      if (response.status === 409 && error.code === 'active_entitlement') {
        const entitlement = await loadEntitlement(email.toLowerCase().trim()).catch(() => currentEntitlement);
        if (entitlement?.isPaid) {
          await clearPendingCheckout();
          figma.ui.postMessage({
            type: 'license-validated',
            data: { isValid: true, licenseKey: email, entitlement }
          });
          figma.notify('Your existing Studio access has been restored.');
          return;
        }
      }
      trackEvent('checkout_error', {
        plan: selectedPlan,
        status: response.status,
        reason: response.status === 409 ? 'active_entitlement' : 'checkout_request_failed'
      });
      figma.notify(error.error || 'Failed to open checkout. Please try again.');
      figma.ui.postMessage({
        type: 'error',
        data: { message: error.error || 'Failed to open checkout. Please try again.' }
      });
    }
  } catch (error) {
    console.error('Checkout error:', error);
    trackEvent('checkout_error', {
      plan: plan || 'monthly',
      reason: 'network_error'
    });
    figma.notify('Network error. Please check your connection and try again.');
    figma.ui.postMessage({
      type: 'error',
      data: { message: 'Network error. Please check your connection and try again.' }
    });
  } finally {
    checkoutInProgress = false;
  }
}

async function handleResumeCheckout(url?: string, email?: string, plan?: string) {
  const pending = await loadPendingCheckout();
  const checkoutUrl = url || pending?.url;
  if (!checkoutUrl) {
    figma.notify('No checkout session found. Start checkout again.');
    return;
  }

  trackEvent('checkout_recovered', {
    plan: plan || pending?.plan || 'monthly',
    email: email || pending?.email || null,
    stripe_checkout_session_id: pending?.sessionId || null,
  });
  figma.openExternal(checkoutUrl);
  trackEvent('checkout_opened', {
    plan: plan || pending?.plan || 'monthly',
    source: 'resume_checkout',
    stripe_checkout_session_id: pending?.sessionId || null,
  });
  figma.notify('Reopening checkout. ProtoVid will keep checking payment status.');
}

async function handleOpenBillingPortal() {
  try {
    const email = await loadEmail();
    const capability = await loadBillingManagementCapability();
    if (email && capability?.email.toLowerCase().trim() === email.toLowerCase().trim()) {
      const response = await fetch(`${BACKEND_URL}/api/billing/portal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ managementToken: capability.token })
      });

      if (response.ok) {
        const data = await response.json();
        if (data.url) {
          figma.openExternal(data.url);
          return;
        }
      } else if (response.status === 403) {
        await clearBillingManagementCapability();
      }
    } else if (capability) {
      await clearBillingManagementCapability();
    }

    // Stripe's hosted login page verifies mailbox ownership and works for
    // purchases made on any device without support or manual provisioning.
    figma.openExternal(`${BACKEND_URL}/account`);
    figma.notify('Opening secure Stripe billing management.');
  } catch (error) {
    console.error('Portal error:', error);
    figma.notify('Network error. Please try again.');
  }
}

async function handleOpenCommunityListing() {
  trackEvent('review_prompt_clicked');
  trackEvent('viral_growth_action', {
    action: 'community_listing_opened',
    source: 'review_prompt'
  });
  figma.openExternal('https://www.figma.com/community/plugin/1606994616321079154');
}

async function validateLicense(licenseKey?: string): Promise<boolean> {
  if (!licenseKey) return false;

  try {
    const response = await fetch(`${BACKEND_URL}/api/validate-license`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenseKey })
    });
    if (response.ok) {
      const data = await response.json();
      return data.valid === true && data.tier === 'pro';
    }
    return false;
  } catch (error) {
    console.error('License validation error:', error);
    return false;
  }
}

// Handle encoding completion from UI
async function handleEncodingComplete(
  isPremium: boolean,
  usedSafeRetry: boolean = false,
  output: {
    exportAttemptId?: string;
    exportId?: string;
    outputWidth?: number;
    outputHeight?: number;
    deliveryProfile?: 'requested' | 'fallback';
    encoder?: string;
    encoderFallbackReason?: string | null;
    frameCount?: number;
    payloadBytes?: number | null;
    uploadDurationMs?: number | null;
    transcodeDurationMs?: number | null;
    exportDurationMs?: number | null;
  } = {}
) {
  try {
    if (!isPremium) {
      const email = await loadEmail();
      if (!currentExportCharged) {
        await reserveFreeExport(email);
      }
      await commitFreeExport(email);
    }
  } catch (error) {
    if (isDevelopment()) {
      console.error('Export allowance update failed:', error);
    }
    // The video already exists, so the success screen must not turn into an
    // error. The next export re-checks the allowance server-side; record the
    // failure so a broken counter shows up in /api/stats instead of silently
    // disabling the free limit (Sept–Dec 2026).
    trackEvent('entitlement_error', {
      stage: 'post_export_commit',
      reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown',
    });
  } finally {
    exportInProgress = false;
  }
  const exportId = output.exportId || output.exportAttemptId || currentExportAttemptId;
  const exportMetadata = {
    export_id: exportId,
    attempt_id: exportId,
    project_id: getOpaqueProjectId(),
    resolution: currentSettings.resolution,
    format: currentSettings.format ?? null,
    isPremium,
    frameCount: output.frameCount ?? currentSettings.frameCount ?? null,
    usedSafeRetry,
    output_width: output.outputWidth ?? null,
    output_height: output.outputHeight ?? null,
    delivery_profile: output.deliveryProfile ?? null,
    encoder: typeof output.encoder === 'string' ? output.encoder.slice(0, 16) : null,
    encoder_fallback_reason: typeof output.encoderFallbackReason === 'string' ? output.encoderFallbackReason.slice(0, 240) : null,
    payload_bytes: output.payloadBytes ?? null,
    upload_duration_ms: output.uploadDurationMs ?? null,
    transcode_duration_ms: output.transcodeDurationMs ?? null,
    export_duration_ms: output.exportDurationMs ?? null,
    first_export: currentExportIsFirst,
  };
  await trackFirstValueOnce(exportMetadata);
  await trackOnboardingCompletedOnce({
    source: 'first_export',
    frameCount: exportMetadata.frameCount,
    resolution: exportMetadata.resolution,
  });
  trackEvent('export_ready', exportMetadata);
  trackEvent('export_completed', exportMetadata);
  // Retain these legacy event names for existing dashboards while the canonical
  // `export_completed` event remains the source of truth going forward.
  trackEvent('export_success', exportMetadata);
  trackEvent('export_succeeded', exportMetadata);
  // `review_prompt_shown` is tracked by the UI when the prompt actually renders.

  // Post-export engagement and upsell triggers
  if (!isPremium) {
    trackEvent('export_success_upsell_opportunity', {
      ...exportMetadata,
      resolution: currentSettings.resolution,
      frameCount: exportMetadata.frameCount ?? 0,
      trigger: 'post_export'
    });

    // Contextual upgrade messaging based on usage
    const frameCount = exportMetadata.frameCount ?? 0;
    if (frameCount >= 10) {
      trackEvent('power_user_post_export', {
        frameCount,
        message: 'complex_prototype_hd_upsell'
      });
    } else if (frameCount >= 5) {
      trackEvent('moderate_user_post_export', {
        frameCount,
        message: 'multi_frame_quality_upsell'
      });
    }
  }
  if (typeof exportId === 'string' && exportId.length > 0) {
    await saveExportPreferences(exportId, currentSettings);
    await addReexportButton(currentSettings);
  }
  figma.ui.postMessage({
    type: 'export-count-updated',
    data: { entitlement: currentEntitlement }
  });
  currentExportAttemptId = null;
}