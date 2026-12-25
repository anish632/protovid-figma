// ProtoVid - Plugin UI (runs in iframe)
import { h, render } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { encodeVideo, isWebMExportAvailable, probeWebMExportSupport, type EncodeTelemetryEvent } from './encoder';
import { encodeShareHeaderValue } from './shareHeaderValue';
import {
  isValidAccountEmail,
  getExportProgressModel,
  getExperimentPrimaryPlan,
  getExportSummaryCopy,
  getPrimaryActionModel,
  getRecoverableErrorModel,
  getRemainingExportsCopy,
  getCheckoutConfirmCopy,
  getPaidAccessActivatedNotice,
  getRestoreResultModel,
  getShareExperimentVariant,
  getResolutionOptions,
  getResolutionSelection,
  mapEncoderProgressToOverall,
  mapPluginProgressToOverall,
  createExportRequestGate,
  finishExportRequest,
  parseVoiceCommand,
  requestExport,
  ExportFormat,
  Resolution,
  VoiceCommand,
} from './uiModel';
import {
  AccountMenu,
  AppHeader,
  EmptyState,
  ErrorState,
  ExportPreview,
  ExportSummary,
  FileSummary,
  FlowStatus,
  FormatSelector,
  Icon,
  InlineNotice,
  ProgressSteps,
  ResolutionSelector,
  SectionCard,
  ShareInvitePanel,
  StickyActionBar,
  SuccessActions,
  TrustRow,
  UpgradeCard,
  UpgradeChoicePanel,
  PostSuccessEmailSave,
  ReviewPrompt,
  CheckoutFeedbackPrompt,
  type CheckoutAbandonReason,
} from './uiComponents';
import type { TrackedEventType } from '../backend/lib/analyticsEvents';
import {
  FREE_RESOLUTION,
  LARGE_FLOW_PASS_ACCESS_DAYS,
  LARGE_FLOW_PASS_CENTS,
  LARGE_FLOW_PASS_DISPLAY,
  PRO_PRICE_MONTHLY_CENTS,
  PRO_PRICE_MONTHLY_DISPLAY,
} from './planConfig';
import {
  ENTITLEMENT_VERIFICATION_ERROR,
  EntitlementResponse,
} from './entitlement';

import { BACKEND_URL } from './config';
import type { AppState, CheckoutPlan, FlowAnalysis, PrototypePath, SavedExportInfo, UpgradeSource } from './ui/state';
import { sendAnalyticsEvent, type AnalyticsPayload } from './ui/analyticsTransport';
import { getVoiceRecognitionConstructor, type VoiceRecognition, type VoiceStatus } from './ui/voice';
import {
  deriveEntitlementState,
  formatAccessEnd,
  getFormatLabel,
  getFormatMime,
  normalizeLayerMotion,
  normalizeTransitionIn,
  pluralize,
  toUint8Array,
} from './ui/helpers';
import { PLUGIN_VERSION } from './version';
import { useCheckoutFlow } from './ui/useCheckoutFlow';

const SETUP_IDLE_CHECKPOINT_SECONDS = [30, 120];
// Figma's plugin window has no WebCodecs, so WebM cannot be made there.
// Refined once the VP9/VP8 check in App finishes.
let webmAvailable = isWebMExportAvailable();

function App() {
  const [state, setState] = useState<AppState>({
    stage: 'loading',
    hasPrototype: false,
    frameCount: 0,
    unconnectedFrameCount: 0,
    connectSelection: false,
    prototypePaths: [],
    selectedPathId: '',
    pathSelectionRequired: false,
    pathEnumerationTruncated: false,
    activeExportFrameCount: 0,
    activeExportAttemptId: null,
    entitlement: null,
    anonymousId: null,
    projectId: null,
    entitlementError: false,
    isPremium: false,
    userEmail: '',
    paymentCheckAvailable: false,
    pricingVariant: 'studio_monthly',
    monthlyPriceLabel: PRO_PRICE_MONTHLY_DISPLAY,
    monthlyAmountCents: PRO_PRICE_MONTHLY_CENTS,
    pricingLoadedEmail: '',
    largeFlowPassAvailable: true,
    largeFlowPassLabel: LARGE_FLOW_PASS_DISPLAY,
    largeFlowPassAmountCents: LARGE_FLOW_PASS_CENTS,
    largeFlowPassAccessDays: LARGE_FLOW_PASS_ACCESS_DAYS,
    offerExperimentId: 'project_pass_primary_v1',
    offerExperimentVariant: 'project_pass_first',
    primaryOffer: 'large_export',
    pendingCheckoutUrl: '',
    pendingCheckoutEmail: '',
    pendingCheckoutPlan: '',
    pendingCheckoutSessionId: '',
    trialExpired: false,
    daysSinceFirstExport: null,
    settings: {
      resolution: FREE_RESOLUTION,
      format: 'mp4',
      showCursor: true
    },
    progress: {
      stage: '',
      percent: 0
    },
    error: null,
    notice: null,
    videoUrl: null,
    downloadFilename: null,
    shareUrl: null,
    ownerShareUrl: null,
    shareState: 'idle',
    outputWidth: null,
    outputHeight: null,
    deliveryProfile: null,
    outputEncoder: null,
    fileSizeBytes: null,
    exportStartedAt: null,
    downloadStarted: false,
    checkoutState: 'idle',
    restoreState: 'idle',
    flowAnalysis: null,
    savedExport: null,
  });
  const [webmSupported, setWebmSupported] = useState(webmAvailable);
  useEffect(() => {
    // WebCodecs can exist without a VP9 or VP8 encoder: hide WebM then too,
    // and move a WebM choice to MP4.
    void probeWebMExportSupport().then(supported => {
      webmAvailable = supported;
      setWebmSupported(supported);
      if (!supported) {
        setState(prev => prev.settings.format === 'webm'
          ? { ...prev, settings: { ...prev.settings, format: 'mp4' } }
          : prev);
      }
    });
  }, []);

  // Email is collected just-in-time at checkout (not before the first export).
  const [needEmail, setNeedEmail] = useState(false);
  const [emailIntent, setEmailIntent] = useState<'checkout' | 'restore' | 'switch' | 'save'>('checkout');
  const [showPostSuccessEmailSave, setShowPostSuccessEmailSave] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState<'unasked' | 'helpful' | 'dismissed'>('unasked');
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>(() =>
    getVoiceRecognitionConstructor() ? 'idle' : 'unsupported'
  );
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  // The window.onmessage handler below is bound once (empty-deps effect), so
  // reading `state` inside it would capture the first render's values forever.
  // Mirror the latest state here and read from the ref inside that handler.
  const stateRef = useRef(state);
  stateRef.current = state;

  const checkoutReturnStageRef = useRef<AppState['stage']>('setup');
  const autoDownloadUrlRef = useRef<string | null>(null);
  const demoStateTrackedRef = useRef(false);
  const limitPaywallViewedRef = useRef(false);
  const postExportUpsellTrackedRef = useRef<string | null>(null);
  const shareDeliveryCtaTrackedRef = useRef<string | null>(null);
  const reviewPromptTrackedRef = useRef<string | null>(null);
  const setupIdleTrackedRef = useRef(new Set<number>());
  const lastSetupInteractionRef = useRef<string | null>(null);
  const postSuccessEmailPromptTrackedRef = useRef(false);
  const postSuccessEmailDismissedRef = useRef(false);
  // Users who never get a prototype detected re-refresh several times (median 6
  // failures per stuck user in production). Escalate once per session so we
  // stop leaving them looping in the empty state.
  const consecutiveFlowFailuresRef = useRef(0);
  const stuckGuideAutoOpenedRef = useRef(false);
  const scanSourceRef = useRef<'refresh' | 'page_change'>('refresh');
  // Set when the page changes while an export is running or on screen.
  const pageChangedRef = useRef(false);
  const pricingEmailRef = useRef('');
  const upgradeSourceRef = useRef<UpgradeSource>('upsell_card');
  const upgradePlanRef = useRef<CheckoutPlan>('monthly');
  const restoreInProgressRef = useRef(false);
  const accountSwitchInProgressRef = useRef(false);
  const exportRequestGateRef = useRef(createExportRequestGate());
  const checkoutRequestLockedRef = useRef(false);
  const voiceRecognitionRef = useRef<VoiceRecognition | null>(null);
  const voiceCommandHandlerRef = useRef<(command: VoiceCommand, transcript: string) => void>(() => {});
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const releaseExportRequest = () => {
    const activeRequestId = exportRequestGateRef.current.activeRequestId;
    if (!activeRequestId) return;
    exportRequestGateRef.current = finishExportRequest(exportRequestGateRef.current, activeRequestId);
  };

  const focusEmailCapture = () => {
    window.setTimeout(() => {
      const input = document.getElementById('account-email') as HTMLInputElement | null;
      input?.scrollIntoView({ block: 'center' });
      input?.focus();
      input?.select();
    }, 0);
  };

  const finishExportTransition = async () => {
    setState(prev => ({
      ...prev,
      progress: {
        stage: 'finalizing',
        percent: Math.max(prev.progress.percent, 96),
      }
    }));
    await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
  };

  // Stop voice recognition on unmount
  useEffect(() => {
    return () => {
      if (voiceRecognitionRef.current) {
        try {
          voiceRecognitionRef.current.stop();
        } catch (_error) {
          // Recognition may already have ended.
        }
        voiceRecognitionRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (state.stage !== 'exporting') {
      setElapsedSeconds(0);
      return;
    }

    const startedAt = state.exportStartedAt || Date.now();
    const updateElapsed = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => clearInterval(timer);
  }, [state.stage, state.exportStartedAt]);

  useEffect(() => {
    // Initialize
    trackUiEvent('flow_detection_started', { source: 'initial' }, { dedupeByExport: true });
    parent.postMessage({ pluginMessage: { type: 'init' } }, '*');

    // Listen for messages from plugin code
    window.onmessage = async (event) => {
      const msg = event.data.pluginMessage;
      if (!msg) return;

      switch (msg.type) {
        case 'analytics-event':
          void sendAnalyticsEvent(msg.data as AnalyticsPayload);
          break;

        case 'preview-state':
          if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') break;
          if (msg.data?.stage !== 'exporting') releaseExportRequest();
          if (msg.data?.downloadStarted && msg.data?.videoUrl) {
            autoDownloadUrlRef.current = msg.data.videoUrl;
          }
          setState(prev => ({
            ...prev,
            ...msg.data,
            settings: msg.data?.settings ? { ...prev.settings, ...msg.data.settings } : prev.settings,
            progress: msg.data?.progress ? { ...prev.progress, ...msg.data.progress } : prev.progress,
          }));
          break;

        case 'init-complete':
          {
          const initPaths: PrototypePath[] = Array.isArray(msg.data.paths) ? msg.data.paths : [];
          const savedExport = msg.data.savedExportPreferences as SavedExportInfo | null;
          const savedPathId = savedExport?.selectedPathId && initPaths.some(path => path.id === savedExport.selectedPathId)
            ? savedExport.selectedPathId
            : '';
          setState(prev => ({
            ...prev,
            stage: 'setup',
            hasPrototype: msg.data.hasPrototype,
            unconnectedFrameCount: typeof msg.data.unconnectedFrameCount === 'number' ? msg.data.unconnectedFrameCount : 0,
            connectSelection: msg.data.connectSelection === true,
            frameCount: msg.data.frameCount,
            prototypePaths: initPaths,
            pathSelectionRequired: msg.data.pathSelectionRequired === true,
            pathEnumerationTruncated: msg.data.pathEnumerationTruncated === true,
            selectedPathId: savedPathId || msg.data.selectedPathId || msg.data.defaultPathId || initPaths[0]?.id || '',
            settings: savedExport?.settings
              ? {
                  ...prev.settings,
                  ...savedExport.settings,
                  format: savedExport.settings.format === 'webm' && !webmAvailable ? 'mp4' : savedExport.settings.format,
                }
              : prev.settings,
            savedExport,
            ...deriveEntitlementState(msg.data.entitlement || null),
            anonymousId: typeof msg.data.anonymousId === 'string' ? msg.data.anonymousId : prev.anonymousId,
            projectId: typeof msg.data.projectId === 'string' ? msg.data.projectId : prev.projectId,
            entitlementError: msg.data.entitlementError === true,
            userEmail: msg.data.savedEmail || '',
            paymentCheckAvailable: msg.data.pendingCheckout ? true : prev.paymentCheckAvailable,
            pendingCheckoutUrl: msg.data.pendingCheckout?.url || '',
            pendingCheckoutEmail: msg.data.pendingCheckout?.email || '',
            pendingCheckoutPlan: msg.data.pendingCheckout?.plan || '',
            pendingCheckoutSessionId: msg.data.pendingCheckout?.sessionId || '',
            checkoutState: msg.data.pendingCheckout ? 'pending' : prev.checkoutState,
            trialExpired: msg.data.trialExpired || false,
            daysSinceFirstExport: msg.data.daysSinceFirstExport || null,
            flowAnalysis: msg.data.flow || null,
            error: msg.data.entitlementError ? ENTITLEMENT_VERIFICATION_ERROR : prev.error
          }));
          trackUiEvent(msg.data.hasPrototype ? 'flow_detected' : 'flow_detection_failed', {
            source: 'initial',
            frameCount: msg.data.frameCount || 0,
            reason: msg.data.hasPrototype ? 'connected_path' : 'no_connected_path',
          });
          if (msg.data.pendingCheckout?.sessionId) {
            void recoverPendingPayment(msg.data.pendingCheckout.sessionId, msg.data.pendingCheckout.plan || '');
          }
          if (msg.data.hasPrototype) {
            consecutiveFlowFailuresRef.current = 0;
          } else {
            handleFlowDetectionFailure('initial');
          }
          if (msg.data.hasPrototype && msg.data.pathSelectionRequired === true && msg.data.defaultPathId) {
            trackUiEvent('prototype_path_auto_selected', {
              source: 'recommended_default',
              pathCount: Array.isArray(msg.data.paths) ? msg.data.paths.length : 0,
            });
          }
          break;
          }

        case 'connectable-frames':
          setState(prev => prev.hasPrototype ? prev : {
            ...prev,
            unconnectedFrameCount: msg.data.unconnectedFrameCount,
            connectSelection: msg.data.connectSelection === true,
          });
          break;

        case 'page-changed':
          if (stateRef.current.stage === 'setup') handleScanPrototype('page_change');
          else pageChangedRef.current = true;
          break;

        case 'export-context':
          setState(prev => ({
            ...prev,
            activeExportAttemptId: typeof msg.data.exportId === 'string' ? msg.data.exportId : prev.activeExportAttemptId,
          }));
          break;

        case 'email-saved': {
          const restored = restoreInProgressRef.current;
          const switched = accountSwitchInProgressRef.current;
          const savedFromSuccess = emailIntent === 'save';
          restoreInProgressRef.current = false;
          accountSwitchInProgressRef.current = false;
          const paidAccessFound = msg.data.entitlement?.isPaid === true;
          setNeedEmail(restored && !paidAccessFound);
          setEmailIntent(restored && !paidAccessFound ? 'restore' : 'checkout');
          if (savedFromSuccess) {
            setShowPostSuccessEmailSave(false);
          }
          setState(prev => ({
            ...prev,
            stage: savedFromSuccess && prev.stage === 'complete' ? 'complete' : 'setup',
            userEmail: msg.data.email,
            ...deriveEntitlementState(msg.data.entitlement || null),
            ...(msg.data.pendingCheckoutCleared ? {
              paymentCheckAvailable: false,
              pendingCheckoutUrl: '',
              pendingCheckoutEmail: '',
              pendingCheckoutPlan: '' as const,
              pendingCheckoutSessionId: '',
            } : {}),
            trialExpired: msg.data.trialExpired || false,
            daysSinceFirstExport: msg.data.daysSinceFirstExport || null,
            restoreState: restored
              ? (paidAccessFound ? 'success' : 'error')
              : switched || savedFromSuccess ? 'success' : prev.restoreState,
            notice: restored
              ? getRestoreResultModel(paidAccessFound ? 'restored' : 'not-found').message
              : switched
                ? paidAccessFound
                  ? `Account switched. ${msg.data.entitlement?.billingAccessKind === 'one_time_access' ? 'Project Pass' : 'Studio'} is active.` : 'Account switched. Your free allowance is available.'
                : savedFromSuccess
                  ? 'Email saved. Upgrade checkout will be faster next time.'
                  : prev.notice
          }));
          if (restored) {
            trackUiEvent(msg.data.entitlement?.isPaid ? 'purchase_restored' : 'purchase_restore_failed', {
              result: msg.data.entitlement?.isPaid ? 'active_plan' : 'not_found',
            });
          }
          break;
        }

        case 'scan-complete': {
          const scannedFrameCount = msg.data.frames.length;
          setState(prev => ({
            ...prev,
            stage: 'setup',
            hasPrototype: scannedFrameCount > 0,
            frameCount: scannedFrameCount,
            unconnectedFrameCount: typeof msg.data.unconnectedFrameCount === 'number' ? msg.data.unconnectedFrameCount : 0,
            connectSelection: msg.data.connectSelection === true,
            prototypePaths: Array.isArray(msg.data.paths) ? msg.data.paths : prev.prototypePaths,
            pathSelectionRequired: msg.data.pathSelectionRequired === true,
            pathEnumerationTruncated: msg.data.pathEnumerationTruncated === true,
            selectedPathId: msg.data.selectedPathId || msg.data.defaultPathId || msg.data.paths?.[0]?.id || prev.selectedPathId,
            flowAnalysis: msg.data.flow || prev.flowAnalysis,
            error: prev.entitlementError
              ? prev.error
              : scannedFrameCount > 0
                ? null
                : 'No prototype connections found yet.'
          }));
          trackUiEvent(scannedFrameCount > 0 ? 'flow_detected' : 'flow_detection_failed', {
            source: scanSourceRef.current,
            frameCount: scannedFrameCount,
            reason: scannedFrameCount > 0 ? 'connected_path' : 'no_connected_path',
          });
          if (scannedFrameCount > 0) {
            consecutiveFlowFailuresRef.current = 0;
          } else if (scanSourceRef.current === 'refresh') {
            handleFlowDetectionFailure('refresh');
          }
          if (scannedFrameCount > 0 && msg.data.pathSelectionRequired === true && msg.data.defaultPathId) {
            trackUiEvent('prototype_path_auto_selected', {
              source: 'recommended_default',
              pathCount: Array.isArray(msg.data.paths) ? msg.data.paths.length : 0,
            });
          }
          break;
        }

        case 'path-selection-required':
          setState(prev => ({
            ...prev,
            stage: 'setup',
            prototypePaths: Array.isArray(msg.data.paths) ? msg.data.paths : prev.prototypePaths,
            selectedPathId: msg.data.defaultPathId || prev.selectedPathId,
            pathSelectionRequired: true,
            pathEnumerationTruncated: msg.data.pathEnumerationTruncated === true,
            error: msg.data.message || 'Choose a connected path before exporting.',
          }));
          break;

        case 'progress':
          setState(prev => ({
            ...prev,
            stage: 'exporting',
            progress: {
              ...msg.data,
              percent: mapPluginProgressToOverall(
                msg.data?.stage || 'capturing',
                msg.data?.percent ?? 0,
                prev.progress.percent,
              ),
            }
          }));
          break;

        case 'encode-frames': {
          const { frames, settings: encSettings } = msg.data;
          const isPremium = msg.data.isPremium === true;
          const exportAttemptId = typeof msg.data.exportAttemptId === 'string' ? msg.data.exportAttemptId : null;
          if (exportAttemptId) {
            setState(prev => ({ ...prev, activeExportAttemptId: exportAttemptId }));
          }
          // Read live state via the ref — this handler's closure is stale.
          const exportEmail = stateRef.current.userEmail;
          const exportAnonymousId = typeof msg.data.anonymousId === 'string'
            ? msg.data.anonymousId
            : stateRef.current.anonymousId;
          const exportResolution = stateRef.current.settings.resolution;
          const exportFrameCount = msg.data.frameCount || stateRef.current.activeExportFrameCount || stateRef.current.frameCount;
          const exportStartedAt = stateRef.current.exportStartedAt || Date.now();
          const emitEncodeTelemetry = (event: EncodeTelemetryEvent) => {
            trackUiEvent(event.eventType, { ...event.metadata, export_id: exportAttemptId }, { dedupeByExport: true });
          };
          const normalizedFrames = frames.map((f: any) => ({
            imageData: toUint8Array(f.imageData),
            width: f.width,
            height: f.height,
            exportScale: typeof f.exportScale === 'number' ? f.exportScale : 1,
            layers: Array.isArray(f.layers) ? f.layers : [],
            transitionIn: normalizeTransitionIn(f.transitionIn),
          }));
          let usedSafeRetry = false;

          try {
            const result = await encodeVideo(
              normalizedFrames,
              encSettings,
              (percent: number) => {
                setState(prev => ({
                  ...prev,
                  progress: {
                    stage: 'encoding',
                    percent: mapEncoderProgressToOverall(percent, prev.progress.percent),
                  }
                }));
              },
              isPremium,  // Pass premium flag for watermark
              {
                email: exportEmail,
                resolution: exportResolution,
                anonymousId: exportAnonymousId || undefined,
                exportId: exportAttemptId || undefined,
                projectId: stateRef.current.projectId || undefined,
                plan: isPremium ? ('pro' as const) : ('free' as const),
                watermarkEnabled: !isPremium,
              },
              { onTelemetry: emitEncodeTelemetry }
            );

            await finishExportTransition();
            releaseExportRequest();
            setState(prev => ({
              ...prev,
              stage: 'complete',
              videoUrl: result.url,
              downloadFilename: result.filename,
              shareUrl: null,
              ownerShareUrl: null,
              shareState: 'idle',
              outputWidth: result.width,
              outputHeight: result.height,
              deliveryProfile: result.deliveryProfile,
              outputEncoder: result.encoder,
              fileSizeBytes: result.fileSizeBytes,
              downloadStarted: false,
            }));

            parent.postMessage({
              pluginMessage: {
                type: 'encoding-complete',
                data: {
                  isPremium,
                  usedSafeRetry,
                  exportAttemptId,
                  outputWidth: result.width,
                  outputHeight: result.height,
                  deliveryProfile: result.deliveryProfile,
                  encoder: result.encoder,
                  encoderFallbackReason: result.encoderFallbackReason,
                  frameCount: exportFrameCount,
                  exportId: exportAttemptId,
                  payloadBytes: result.payloadBytes ?? null,
                  uploadDurationMs: result.uploadDurationMs ?? null,
                  transcodeDurationMs: result.transcodeDurationMs ?? null,
                  exportDurationMs: Date.now() - exportStartedAt,
                }
              }
            }, '*');
          } catch (firstError: any) {
            const firstMessage = firstError?.message || 'Video encoding failed';

            // Determine first error source for smarter safe retry
            const firstWasBackend = firstMessage.startsWith('BACKEND_TRANSCODE:');

            trackUiEvent('export_safe_retry_started', {
              firstErrorSource: firstWasBackend ? 'backend' : 'browser',
              attempt_id: exportAttemptId,
              originalResolution: exportResolution,
              frameCount: exportFrameCount,
            }, { dedupeByExport: true });

            try {
              usedSafeRetry = true;
              setState(prev => ({
                ...prev,
                progress: {
                  stage: 'retrying safer 720p export',
                  percent: Math.max(prev.progress.percent, 60),
                }
              }));

              const safeRetryContext = {
                email: exportEmail,
                resolution: 'safe_720p',
                anonymousId: exportAnonymousId || undefined,
                exportId: exportAttemptId || undefined,
                projectId: stateRef.current.projectId || undefined,
                plan: isPremium ? ('pro' as const) : ('free' as const),
                watermarkEnabled: !isPremium,
              };
              // Smart safe retry: if first was backend, try a simpler client-side encode;
              // if first was client-side, force the lean backend fallback.
              const safeRetryOptions = firstWasBackend
                ? {
                    forceBackend: false,
                    disableTransitions: true,
                    maxWidth: 1280,
                    maxHeight: 720,
                    holdSeconds: 1,
                    jpegQuality: 0.82,
                    onTelemetry: emitEncodeTelemetry,
                  }
                : {
                    forceBackend: true,
                  safeMode: true,
                  onTelemetry: emitEncodeTelemetry,
                  };

              const result = await encodeVideo(
                normalizedFrames,
                encSettings,
                (percent: number) => {
                  setState(prev => ({
                    ...prev,
                    progress: {
                      stage: 'retrying safer 720p export',
                      percent: mapEncoderProgressToOverall(percent, prev.progress.percent),
                    }
                  }));
                },
                isPremium,
                safeRetryContext,
                safeRetryOptions
              );

              trackUiEvent('export_safe_retry_succeeded', {
                originalResolution: exportResolution,
                frameCount: exportFrameCount,
                attempt_id: exportAttemptId,
                retryStrategy: firstWasBackend ? 'client_after_backend' : 'backend_after_client',
              }, { dedupeByExport: true });

              await finishExportTransition();
              releaseExportRequest();
              setState(prev => ({
                ...prev,
                stage: 'complete',
                videoUrl: result.url,
                downloadFilename: result.filename,
                  shareUrl: null,
                  ownerShareUrl: null,
                shareState: 'idle',
                outputWidth: result.width,
                outputHeight: result.height,
                deliveryProfile: result.deliveryProfile,
                outputEncoder: result.encoder,
                fileSizeBytes: result.fileSizeBytes,
                downloadStarted: false,
              }));

              parent.postMessage({
                pluginMessage: {
                  type: 'encoding-complete',
                  data: {
                  isPremium,
                  usedSafeRetry,
                  exportAttemptId,
                  outputWidth: result.width,
                    outputHeight: result.height,
                    deliveryProfile: result.deliveryProfile,
                    encoder: result.encoder,
                    encoderFallbackReason: result.encoderFallbackReason,
                    frameCount: exportFrameCount,
                    exportId: exportAttemptId,
                    payloadBytes: result.payloadBytes ?? null,
                    uploadDurationMs: result.uploadDurationMs ?? null,
                    transcodeDurationMs: result.transcodeDurationMs ?? null,
                    exportDurationMs: Date.now() - exportStartedAt,
                  }
                }
              }, '*');
            } catch (safeError: any) {
              const safeMessage = safeError?.message || 'Video encoding failed';
              trackUiEvent('export_safe_retry_failed', {
                frameCount: exportFrameCount,
                attempt_id: exportAttemptId,
                retryStrategy: firstWasBackend ? 'client_after_backend' : 'backend_after_client',
                firstErrorSource: firstWasBackend ? 'backend' : 'browser',
              }, { dedupeByExport: true });
              // Extract backend error details for better diagnostics
              let backendErrorType: string | null = null;
              let inputSizeMB: number | null = null;
              let backendFrameCount: number | null = null;
              let backendResolution: string | null = null;

              if (safeMessage.startsWith('BACKEND_TRANSCODE:')) {
                // Parse the structured error message: msg:<error>|size:<mb>|frames:<n>|res:<res>
                const contextStr = safeMessage.slice('BACKEND_TRANSCODE: '.length);
                const parts = contextStr.split('|');

                for (const part of parts) {
                  // Check for FFmpeg error category in brackets [category]
                  const categoryMatch = part.match(/\[(\w+)\]/);
                  if (categoryMatch) {
                    const category = categoryMatch[1];
                    if (category === 'timeout' || category === 'timed_out') {
                      backendErrorType = 'timeout';
                    } else if (category === 'out_of_memory') {
                      backendErrorType = 'memory_limit';
                    } else if (category === 'invalid_input' || category === 'file_not_found') {
                      backendErrorType = category;
                    } else if (category === 'unsupported_format') {
                      backendErrorType = 'unsupported_format';
                    } else if (category === 'ffmpeg_missing') {
                      backendErrorType = 'ffmpeg_missing';
                    } else {
                      backendErrorType = category || 'unknown_backend_error';
                    }
                    continue;
                  }

                  if (part.startsWith('msg:')) {
                    const msg = part.slice(4);
                    if (msg.includes('timeout') || msg.includes('timed out')) {
                      backendErrorType = 'timeout';
                    } else if (msg.includes('No video data') || msg.includes('empty')) {
                      backendErrorType = 'no_data';
                    } else if (msg.includes('FFmpeg') || msg.includes('ffmpeg')) {
                      backendErrorType = 'ffmpeg_error';
                    } else if (msg.includes('ffmpeg binary not found')) {
                      backendErrorType = 'ffmpeg_missing';
                    } else if (msg.includes('file size') || msg.includes('too large') || msg.includes('limit')) {
                      backendErrorType = 'file_too_large';
                    } else if (msg.includes('memory') || msg.includes('heap')) {
                      backendErrorType = 'memory_limit';
                    } else {
                      backendErrorType = 'unknown_backend_error';
                    }
                  } else if (part.startsWith('code:')) {
                    const code = part.slice(5).trim();
                    if (code === 'memory_limit') backendErrorType = 'memory_limit';
                    else if (code === 'timeout') backendErrorType = 'timeout';
                    else if (code === 'invalid_input') backendErrorType = 'invalid_input';
                    else if (code === 'unsupported_format') backendErrorType = 'unsupported_format';
                    else if (code === 'ffmpeg_missing') backendErrorType = 'ffmpeg_missing';
                    else if (code === 'payload_too_large') backendErrorType = 'payload_too_large';
                    else if (code) backendErrorType = code;
                  } else if (part.startsWith('size:')) {
                    const sizeStr = part.slice(5).replace('mb', '').trim();
                    inputSizeMB = parseFloat(sizeStr) || null;
                  } else if (part.startsWith('frames:')) {
                    backendFrameCount = parseInt(part.slice(7), 10) || null;
                  } else if (part.startsWith('res:')) {
                    backendResolution = part.slice(4);
                  }
                }

                // Default if no type was extracted from message
                if (!backendErrorType) {
                  backendErrorType = 'unknown_backend_error';
                }
              }

              parent.postMessage({
                pluginMessage: {
                  type: 'encoding-failed',
                  data: {
                    firstErrorSource: firstWasBackend ? 'backend' : 'browser',
                    source: safeMessage.startsWith('BACKEND_TRANSCODE:')
                      ? 'backend-transcode'
                      : 'browser-encode',
                    frameCount: exportFrameCount,
                    exportAttemptId,
                    backendErrorType: backendErrorType,
                    inputSizeMB: inputSizeMB,
                    backendFrameCount: backendFrameCount,
                    backendResolution: backendResolution,
                    safeRetryUsed: true
                  }
                }
              }, '*');
              const payloadTooLarge = safeMessage.includes('[payload_too_large]');
              releaseExportRequest();
              setState(prev => ({
                ...prev,
                stage: 'setup',
                error: payloadTooLarge
                  ? 'This prototype is too large to send as one export. ProtoVid tried smaller compatibility profiles; shorten the flow or remove oversized assets, then try again.'
                  : 'Export failed after a safer 720p retry. Please try again, or reduce the prototype to fewer connected frames.'
              }));
            }
          }
          break;
        }

        case 'export-count-updated':
          setState(prev => ({
            ...prev,
            ...deriveEntitlementState(msg.data.entitlement || prev.entitlement)
          }));
          break;

        case 'license-validated':
          checkoutRequestLockedRef.current = false;
          setState(prev => ({
            ...prev,
            ...deriveEntitlementState(msg.data.entitlement || prev.entitlement),
            isPremium: msg.data.entitlement?.isPaid ?? msg.data.isValid,
            paymentCheckAvailable: msg.data.entitlement?.isPaid || msg.data.isValid ? false : prev.paymentCheckAvailable,
            pendingCheckoutUrl: msg.data.entitlement?.isPaid || msg.data.isValid ? '' : prev.pendingCheckoutUrl,
            pendingCheckoutEmail: msg.data.entitlement?.isPaid || msg.data.isValid ? '' : prev.pendingCheckoutEmail,
            pendingCheckoutPlan: msg.data.entitlement?.isPaid || msg.data.isValid ? '' : prev.pendingCheckoutPlan,
            pendingCheckoutSessionId: msg.data.entitlement?.isPaid || msg.data.isValid ? '' : prev.pendingCheckoutSessionId,
            checkoutState: msg.data.entitlement?.isPaid || msg.data.isValid ? 'success' : prev.checkoutState
          }));
          break;

        case 'checkout-opened':
          checkoutRequestLockedRef.current = false;
          setState(prev => ({
            ...prev,
            pendingCheckoutUrl: msg.data.url || prev.pendingCheckoutUrl,
            pendingCheckoutEmail: msg.data.email || prev.pendingCheckoutEmail,
            pendingCheckoutPlan: msg.data.plan || prev.pendingCheckoutPlan,
            pendingCheckoutSessionId: msg.data.sessionId || prev.pendingCheckoutSessionId,
            paymentCheckAvailable: true,
            checkoutState: 'pending'
          }));
          // Start auto-polling for payment completion
          startPaymentPolling(msg.data.email, msg.data.plan || '', msg.data.sessionId || '');
          break;

        case 'free-limit-reached':
          releaseExportRequest();
          setState(prev => ({
            ...prev,
            stage: 'setup',
            ...deriveEntitlementState(msg.data.entitlement || prev.entitlement),
            isPremium: false,
            trialExpired: msg.data.trialExpired || false,
            daysSinceFirstExport: msg.data.daysSinceFirstExport || null,
            paymentCheckAvailable: false,
            error: null
          }));
          break;

        case 'entitlement-error':
          releaseExportRequest();
          setState(prev => ({
            ...prev,
            stage: prev.stage === 'complete' ? 'complete' : 'setup',
            entitlement: null,
            entitlementError: true,
            isPremium: false,
            error: msg.data.message || ENTITLEMENT_VERIFICATION_ERROR
          }));
          break;

        case 'error':
          releaseExportRequest();
          setState(prev => ({
            ...prev,
            stage: prev.stage === 'complete' ? 'complete' : 'setup',
            error: msg.data.message,
            checkoutState: prev.checkoutState === 'opening' ? 'error' : prev.checkoutState,
            restoreState: prev.restoreState === 'checking' ? 'error' : prev.restoreState,
          }));
          checkoutRequestLockedRef.current = false;
          break;
      }
    };
  }, []);

  useEffect(() => {
    const isNoPrototypeSurface = !state.hasPrototype && state.stage === 'setup';
    if (!isNoPrototypeSurface || demoStateTrackedRef.current) return;

    demoStateTrackedRef.current = true;
    trackUiEvent('demo_state_shown', { surface: state.stage, reason: 'no_prototype' }, { dedupeByExport: true });
  }, [state.hasPrototype, state.stage]);

  useEffect(() => {
    if (!state.entitlement || state.entitlementError) return;
    if (state.isPremium) {
      limitPaywallViewedRef.current = false;
      return;
    }
    const pricingReady = state.userEmail
      ? state.pricingLoadedEmail === state.userEmail.toLowerCase().trim()
      : true;
    if (!pricingReady) return;

    const freeLimitHit = state.entitlement.upgradeRequired;

    if (state.stage === 'setup' && freeLimitHit && !limitPaywallViewedRef.current) {
      limitPaywallViewedRef.current = true;
      trackUiEvent('paywall_viewed', {
        reason: 'free_limit_hit',
        trigger: 'free_limit_ui_shown',
        exportCount: state.entitlement.freeExportsUsed,
        freeLimit: state.entitlement.freeExportsLimit,
        free_tier_experiment_id: state.entitlement.freeTierExperimentId || null,
        pricingVariant: state.pricingVariant,
        priceLabel: state.monthlyPriceLabel,
        amountCents: state.monthlyAmountCents,
        offer_experiment_id: state.offerExperimentId,
        offer_experiment_variant: state.offerExperimentVariant,
        primary_offer: state.primaryOffer,
      }, { dedupeByExport: true });
    }
  }, [state.entitlement, state.entitlementError, state.isPremium, state.stage, state.hasPrototype, state.userEmail, state.pricingLoadedEmail, state.pricingVariant, state.monthlyPriceLabel, state.monthlyAmountCents, state.offerExperimentId, state.offerExperimentVariant, state.primaryOffer]);

  useEffect(() => {
    const email = state.userEmail.toLowerCase().trim();
    const pricingKey = `${email && email.includes('@') ? email : 'anonymous'}:${state.anonymousId || 'none'}`;
    if (pricingEmailRef.current === pricingKey) return;

    pricingEmailRef.current = pricingKey;
    fetch(`${BACKEND_URL}/api/billing/pricing-variant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(email && email.includes('@') ? { email } : {}),
        plan: 'monthly',
        ...(state.anonymousId ? { anonymousId: state.anonymousId } : {}),
      })
    })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        setState(prev => {
          if (!data?.pricingVariant || !data?.priceLabel) {
            return { ...prev, pricingLoadedEmail: email };
          }
          const pass = data.largeFlowPass;
          const offerExperiment = data.offerExperiment;
          return {
            ...prev,
            pricingVariant: data.pricingVariant,
            monthlyPriceLabel: data.priceLabel,
            monthlyAmountCents: data.amountCents || prev.monthlyAmountCents,
            largeFlowPassAvailable: pass?.available === true,
            largeFlowPassLabel: pass?.priceLabel || prev.largeFlowPassLabel,
            largeFlowPassAmountCents: pass?.amountCents || prev.largeFlowPassAmountCents,
            largeFlowPassAccessDays: pass?.accessDays || prev.largeFlowPassAccessDays,
            offerExperimentId: offerExperiment?.id || prev.offerExperimentId,
            offerExperimentVariant: offerExperiment?.variant === 'project_pass_first'
              ? 'project_pass_first'
              : 'pro_first',
            primaryOffer: offerExperiment?.primaryOffer === 'large_export'
              ? 'large_export'
              : 'monthly',
            pricingLoadedEmail: email
          };
        });
      })
      .catch(() => {
        setState(prev => ({ ...prev, pricingLoadedEmail: email }));
      });
  }, [state.userEmail, state.anonymousId]);

  useEffect(() => {
    if (state.stage !== 'complete' || !state.videoUrl || autoDownloadUrlRef.current === state.videoUrl) return;

    autoDownloadUrlRef.current = state.videoUrl;
    window.setTimeout(() => {
      const link = document.createElement('a');
      link.href = state.videoUrl!;
      link.download = state.downloadFilename || `protovid-export.${state.settings.format}`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
            setState(prev => ({ ...prev, downloadStarted: true }));
            trackUiEvent('download_started', {
              source: 'auto',
              resolution: state.settings.resolution,
              frameCount: state.activeExportFrameCount || state.frameCount,
            });
            trackUiEvent('download_clicked', {
        source: 'auto',
        resolution: state.settings.resolution,
        isPremium: state.isPremium,
        frameCount: state.activeExportFrameCount || state.frameCount,
        attempt_id: state.activeExportAttemptId,
      });
    }, 250);
  }, [state.stage, state.videoUrl, state.downloadFilename, state.settings.resolution, state.isPremium, state.frameCount, state.activeExportFrameCount, state.activeExportAttemptId]);

  useEffect(() => {
    if (state.stage !== 'complete' || state.isPremium || !state.videoUrl || postExportUpsellTrackedRef.current === state.videoUrl) return;
    postExportUpsellTrackedRef.current = state.videoUrl;
    trackUiEvent('upsell_viewed', {
      upsell_context: 'post_export',
      frameCount: state.activeExportFrameCount || state.frameCount,
      attempt_id: state.activeExportAttemptId,
      remainingExports: state.entitlement?.freeExportsRemaining ?? null,
      pricingVariant: state.pricingVariant,
      priceLabel: state.monthlyPriceLabel,
      amountCents: state.monthlyAmountCents,
      offer_experiment_id: state.offerExperimentId,
      offer_experiment_variant: state.offerExperimentVariant,
      primary_offer: state.primaryOffer,
    });
    trackUiEvent('upsell_card_viewed', {
      upsell_context: 'post_export',
      reason: 'post_export',
      trigger: 'post_export_upgrade_card',
      frameCount: state.activeExportFrameCount || state.frameCount,
      attempt_id: state.activeExportAttemptId,
      remainingExports: state.entitlement?.freeExportsRemaining ?? null,
      pricingVariant: state.pricingVariant,
      priceLabel: state.monthlyPriceLabel,
      amountCents: state.monthlyAmountCents,
      offer_experiment_id: state.offerExperimentId,
      offer_experiment_variant: state.offerExperimentVariant,
      primary_offer: state.primaryOffer,
    });
    trackUiEvent('upgrade_viewed', {
      source: 'post_export',
      frameCount: state.activeExportFrameCount || state.frameCount,
      remainingExports: state.entitlement?.freeExportsRemaining ?? null,
      offer_experiment_id: state.offerExperimentId,
      offer_experiment_variant: state.offerExperimentVariant,
      primary_offer: state.primaryOffer,
    });
  }, [state.stage, state.isPremium, state.videoUrl, state.activeExportFrameCount, state.activeExportAttemptId, state.frameCount, state.entitlement, state.pricingVariant, state.monthlyPriceLabel, state.monthlyAmountCents, state.offerExperimentId, state.offerExperimentVariant, state.primaryOffer]);

  useEffect(() => {
    if (state.stage !== 'complete' || !state.videoUrl || state.settings.format !== 'mp4' || shareDeliveryCtaTrackedRef.current === state.videoUrl) return;
    shareDeliveryCtaTrackedRef.current = state.videoUrl;
    trackUiEvent('share_delivery_cta_viewed', {
      source: 'success_screen',
      frameCount: state.activeExportFrameCount || state.frameCount,
      isPremium: state.isPremium,
    });
  }, [state.stage, state.videoUrl, state.settings.format, state.activeExportFrameCount, state.frameCount, state.isPremium]);

  // A third of actors who reach export setup never press export, and plugin
  // close can't be tracked reliably. Dwell checkpoints stand in for it: an
  // actor with a checkpoint but no export_started left from this screen, and
  // last_interaction says what they touched before leaving.
  useEffect(() => {
    if (state.stage !== 'setup' || !state.hasPrototype) return;
    const timers = SETUP_IDLE_CHECKPOINT_SECONDS
      .filter(seconds => !setupIdleTrackedRef.current.has(seconds))
      .map(seconds => window.setTimeout(() => {
        setupIdleTrackedRef.current.add(seconds);
        const current = stateRef.current;
        trackUiEvent('export_setup_idle', {
          seconds,
          last_interaction: lastSetupInteractionRef.current,
          resolution: current.settings.resolution,
          format: current.settings.format,
          frameCount: current.frameCount,
          pathCount: current.prototypePaths.length,
          isPremium: current.isPremium,
        });
      }, seconds * 1000));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [state.stage, state.hasPrototype]);

  useEffect(() => {
    // Most free users export only once, so gating the email prompt at 2+
    // exports meant it almost never appeared. Ask after any successful export
    // (the user has already gotten value); a dismiss ref still prevents
    // repeated nagging within the same session.
    const hasMeaningfulEmailMoment = (state.entitlement?.freeExportsUsed ?? 0) >= 1;
    if (state.stage !== 'complete' || state.isPremium || state.userEmail.trim().includes('@') || !hasMeaningfulEmailMoment) {
      if (state.stage !== 'complete') {
        setShowPostSuccessEmailSave(false);
        postSuccessEmailDismissedRef.current = false;
      }
      return;
    }
    if (postSuccessEmailDismissedRef.current) return;
    setShowPostSuccessEmailSave(true);
    if (!postSuccessEmailPromptTrackedRef.current) {
      postSuccessEmailPromptTrackedRef.current = true;
      trackUiEvent('post_success_email_prompt_shown', {
        frameCount: state.activeExportFrameCount || state.frameCount,
        attempt_id: state.activeExportAttemptId,
        exportsUsed: state.entitlement?.freeExportsUsed ?? null,
      });
    }
  }, [state.stage, state.isPremium, state.userEmail, state.entitlement, state.activeExportFrameCount, state.frameCount, state.activeExportAttemptId]);

  const handleRetryEntitlement = () => {
    setState(prev => ({
      ...prev,
      stage: 'loading',
      error: null,
      notice: null,
      entitlementError: false
    }));
    parent.postMessage({ pluginMessage: { type: 'init' } }, '*');
  };

  const handleRestorePurchase = () => {
    const email = state.userEmail.trim();
    if (!email || !email.includes('@')) {
      setState(prev => ({ ...prev, error: 'Please enter a valid email address' }));
      return;
    }
    restoreInProgressRef.current = true;
    trackUiEvent('purchase_restore_started');
    setState(prev => ({ ...prev, error: null, notice: null, restoreState: 'checking' }));
    parent.postMessage({
      pluginMessage: { type: 'save-email', data: { email } }
    }, '*');
  };

  const handleStartRestorePurchase = () => {
    restoreInProgressRef.current = false;
    setEmailIntent('restore');
    setNeedEmail(true);
    setState(prev => ({ ...prev, error: null, notice: null }));
    focusEmailCapture();
  };

  const handleStartUseAnotherEmail = () => {
    accountSwitchInProgressRef.current = true;
    setEmailIntent('switch');
    setNeedEmail(true);
    setState(prev => ({ ...prev, error: null, notice: null, restoreState: 'idle' }));
    focusEmailCapture();
  };

  const handleSwitchAccount = () => {
    const email = state.userEmail.trim();
    if (!email || !email.includes('@')) {
      setState(prev => ({ ...prev, error: 'Please enter a valid email address' }));
      return;
    }
    accountSwitchInProgressRef.current = true;
    setState(prev => ({ ...prev, error: null, notice: null }));
    parent.postMessage({
      pluginMessage: { type: 'save-email', data: { email, source: 'account_switch' } }
    }, '*');
  };

  const handleSaveAccountEmail = () => {
    const email = state.userEmail.trim();
    if (!email || !email.includes('@')) {
      setState(prev => ({ ...prev, error: 'Please enter a valid email address' }));
      return;
    }
    setEmailIntent('save');
    setState(prev => ({ ...prev, error: null }));
    trackUiEvent('post_success_email_save_clicked', {
      frameCount: state.activeExportFrameCount || selectedPathFrameCount,
      attempt_id: state.activeExportAttemptId,
    });
    parent.postMessage({
      pluginMessage: { type: 'save-email', data: { email, source: 'post_export_success' } }
    }, '*');
  };

  const handleDismissPostSuccessEmail = () => {
    postSuccessEmailDismissedRef.current = true;
    setShowPostSuccessEmailSave(false);
    trackUiEvent('post_success_email_dismissed', {
      frameCount: state.activeExportFrameCount || selectedPathFrameCount,
      attempt_id: state.activeExportAttemptId,
    });
  };

  const handleExport = (resolutionOverride?: Resolution) => {
    if (state.stage === 'exporting') return;
    const settings = resolutionOverride ? { ...state.settings, resolution: resolutionOverride } : state.settings;
    if (!state.entitlement) {
      setState(prev => ({
        ...prev,
        entitlementError: true,
        error: ENTITLEMENT_VERIFICATION_ERROR
      }));
      return;
    }
    if (state.pathSelectionRequired && !selectedPath) {
      setState(prev => ({ ...prev, error: 'Choose a connected prototype path before exporting.', notice: null }));
      return;
    }
    const requestDecision = requestExport(exportRequestGateRef.current, `ui-${Date.now()}`);
    if (!requestDecision.accepted) return;
    exportRequestGateRef.current = requestDecision.gate;
    trackUiEvent('export_clicked', {
      resolution: settings.resolution,
      format: settings.format,
      switched_from_paid_resolution: resolutionOverride ? state.settings.resolution : null,
      isPremium: state.isPremium,
      remainingExports: state.entitlement.freeExportsRemaining,
      freeLimit: state.entitlement.freeExportsLimit,
      free_tier_experiment_id: state.entitlement.freeTierExperimentId || null,
      frameCount: selectedPathFrameCount,
    });
    setState(prev => ({
      ...prev,
      error: null,
      notice: null,
      stage: 'exporting',
      settings,
      activeExportFrameCount: selectedPathFrameCount,
      activeExportAttemptId: null,
      outputWidth: null,
      outputHeight: null,
      deliveryProfile: null,
      outputEncoder: null,
      fileSizeBytes: null,
      exportStartedAt: Date.now(),
      downloadStarted: false,
      progress: { stage: 'preparing', percent: 0 },
    }));
    parent.postMessage({
      pluginMessage: {
        type: 'export-video',
        data: {
          ...settings,
          frameCount: selectedPathFrameCount,
          licenseKey: state.userEmail,
          selectedPathId: selectedPath?.id,
          selectedPathFrameIds: selectedPath?.frameIds,
        }
      }
    }, '*');
  };

  const handleScanPrototype = (source: 'refresh' | 'page_change' = 'refresh') => {
    scanSourceRef.current = source;
    trackUiEvent('flow_detection_started', { source });
    setState(prev => ({
      ...prev,
      stage: 'scanning',
      error: prev.entitlementError ? prev.error : null,
      notice: null
    }));
    parent.postMessage({ pluginMessage: { type: 'scan-prototype' } }, '*');
  };

  const handleOpenCheckout = (
    source: UpgradeSource = freeUsed ? 'free_limit_paywall' : 'upsell_card',
    plan: CheckoutPlan = 'monthly',
    fromEmailPrompt = false
  ) => {
    if (checkoutRequestLockedRef.current) return;
    lastSetupInteractionRef.current = `checkout:${plan}`;
    const email = state.userEmail.trim().toLowerCase();
    upgradeSourceRef.current = source;
    upgradePlanRef.current = plan;
    const isLargeFlowPass = plan === 'large_export';
    trackUiEvent(fromEmailPrompt ? 'checkout_email_submitted' : 'upgrade_clicked', {
      source,
      plan,
      upsell_context: source === 'large_flow_pass' ? 'project_delivery' : source === 'free_limit_paywall' ? 'free_limit' : 'post_export',
      pricingVariant: state.pricingVariant,
      priceLabel: isLargeFlowPass ? state.largeFlowPassLabel : state.monthlyPriceLabel,
      amountCents: isLargeFlowPass ? state.largeFlowPassAmountCents : state.monthlyAmountCents,
      offer_experiment_id: state.offerExperimentId,
      offer_experiment_variant: state.offerExperimentVariant,
      primary_offer: state.primaryOffer,
      freeLimit: state.entitlement?.freeExportsLimit ?? null,
      free_tier_experiment_id: state.entitlement?.freeTierExperimentId || null,
      frameCount: selectedPathFrameCount
    });
    // No email gate: open checkout immediately. Stripe's hosted page collects the
    // email, and payment is detected by checkout sessionId. An already-known email
    // is passed through so returning buyers skip re-entering it.
    setNeedEmail(false);
    checkoutRequestLockedRef.current = true;
    checkoutReturnStageRef.current = state.stage;
    setState(prev => ({ ...prev, error: null, checkoutState: 'opening', notice: null }));
    parent.postMessage({
      pluginMessage: {
        type: 'open-checkout',
        data: {
          email: isValidAccountEmail(email) ? email : '',
          plan,
          pricingVariant: state.pricingVariant,
          priceLabel: isLargeFlowPass ? state.largeFlowPassLabel : state.monthlyPriceLabel,
          amountCents: isLargeFlowPass ? state.largeFlowPassAmountCents : state.monthlyAmountCents,
          source,
          offerExperimentId: state.offerExperimentId,
          offerExperimentVariant: state.offerExperimentVariant,
          primaryOffer: state.primaryOffer,
          frameCount: selectedPathFrameCount
        }
      }
    }, '*');
  };

  const handleResumeCheckout = () => {
    if (!state.pendingCheckoutUrl) {
      handleOpenCheckout(
        state.pendingCheckoutPlan === 'large_export' ? 'large_flow_pass' : 'upsell_card',
        state.pendingCheckoutPlan === 'large_export' ? 'large_export' : 'monthly'
      );
      return;
    }
    trackUiEvent('checkout_recovered', {
      plan: state.pendingCheckoutPlan || 'monthly',
      frameCount: selectedPathFrameCount
    });
    parent.postMessage({
      pluginMessage: {
        type: 'resume-checkout',
        data: {
          url: state.pendingCheckoutUrl,
          email: state.pendingCheckoutEmail || state.userEmail,
          plan: state.pendingCheckoutPlan || 'monthly',
          sessionId: state.pendingCheckoutSessionId || undefined
        }
      }
    }, '*');
    if (state.pendingCheckoutEmail || state.userEmail || state.pendingCheckoutSessionId) {
      startPaymentPolling(
        state.pendingCheckoutEmail || state.userEmail,
        state.pendingCheckoutPlan || '',
        state.pendingCheckoutSessionId || '',
      );
    }
  };

  const handleManualPaymentCheck = () => {
    const email = state.userEmail;
    const sessionId = state.pendingCheckoutSessionId;
    // With anonymous checkout there may be no email yet; a pending sessionId is
    // enough to confirm payment.
    if ((!email || !email.includes('@')) && !sessionId) return;
    trackUiEvent('payment_status_checked', {
      source: 'manual',
      plan: state.pendingCheckoutPlan || 'monthly',
    }, { dedupeByExport: true });
    setState(prev => ({ ...prev, stage: 'checking-payment', paymentCheckAvailable: false }));
    startPaymentPolling(email, state.pendingCheckoutPlan || '', sessionId || '');
  };

  const handleClosePlugin = () => {
    parent.postMessage({ pluginMessage: { type: 'cancel' } }, '*');
  };

  const handleOpenSetupGuide = () => {
    parent.postMessage({ pluginMessage: { type: 'open-setup-guide' } }, '*');
  };

  const handleFlowDetectionFailure = (source: 'initial' | 'refresh') => {
    consecutiveFlowFailuresRef.current += 1;
    if (consecutiveFlowFailuresRef.current >= 2 && !stuckGuideAutoOpenedRef.current) {
      stuckGuideAutoOpenedRef.current = true;
      trackUiEvent('flow_detection_stuck', {
        source,
        failureCount: consecutiveFlowFailuresRef.current,
      });
      handleOpenSetupGuide();
    }
  };

  const handleOpenSubscriptionManagement = () => {
    if (state.entitlement?.billingAccessKind === 'one_time_access') return;
    parent.postMessage({ pluginMessage: { type: 'open-billing-portal' } }, '*');
  };

  const handleOpenCommunityListing = () => {
    parent.postMessage({ pluginMessage: { type: 'open-community-listing' } }, '*');
  };

  // The only way the UI records an event. The plugin sandbox's trackEvent adds
  // identity, project and export context, then hands the payload back to
  // sendAnalyticsEvent for delivery.
  const trackUiEvent = (
    eventType: TrackedEventType,
    metadata?: Record<string, string | number | boolean | null>,
    options: { dedupeByExport?: boolean } = {},
  ) => {
    const activeExportId = stateRef.current.activeExportAttemptId;
    parent.postMessage({
      pluginMessage: {
        type: 'track-event',
        data: {
          eventType,
          metadata: { ...(activeExportId ? { export_id: activeExportId } : {}), ...(metadata || {}) },
          dedupeByExport: options.dedupeByExport === true,
        },
      },
    }, '*');
  };

  const {
    checkoutFeedback,
    startPaymentPolling,
    recoverPendingPayment,
    handleCancelPaymentCheck,
    handleCheckoutFeedback,
  } = useCheckoutFlow({ setState, stateRef, trackUiEvent, upgradePlanRef, checkoutReturnStageRef });

  const handleResolutionChange = (value: string) => {
    lastSetupInteractionRef.current = `resolution:${value}`;
    trackUiEvent('resolution_selected', {
      resolution: value,
      isPremium: state.isPremium,
      source: 'resolution_selector',
    });
    trackUiEvent('export_settings_changed', {
      setting: 'resolution',
      value,
      isPremium: state.isPremium
    });
    const resolution = value as Resolution;
    const selection = getResolutionSelection(resolution, state.isPremium ? 'pro' : 'free');
    if (selection.requiresUpgrade) {
      trackUiEvent('selected_paid_feature', {
        feature: resolution,
        source: 'resolution_selector',
        upsell_context: 'direct_paid_option',
      });
      trackUiEvent('upsell_viewed', {
        upsell_context: 'direct_paid_option',
        selected_paid_feature: resolution,
      });
    }
    setState(prev => ({
      ...prev,
      settings: { ...prev.settings, resolution },
      error: null,
      notice: null,
    }));
  };

  const handleFormatChange = (format: ExportFormat) => {
    lastSetupInteractionRef.current = `format:${format}`;
    trackUiEvent('format_interest', {
      format,
      source: 'format_selector',
      isPremium: state.isPremium,
    });
    trackUiEvent('export_settings_changed', {
      setting: 'format',
      value: format,
      isPremium: state.isPremium,
    });
    setState(prev => ({
      ...prev,
      settings: { ...prev.settings, format },
      error: null,
      notice: null,
    }));
  };

  const handlePathChange = (pathId: string) => {
    const path = state.prototypePaths.find(candidate => candidate.id === pathId);
    if (!path) return;
    setState(prev => ({ ...prev, selectedPathId: pathId, pathSelectionRequired: false, error: null, notice: null }));
    trackUiEvent('prototype_path_selected', {
      frameCount: path.frameCount,
      pathCount: state.prototypePaths.length,
      source: 'ui_selection',
    });
  };

  const handleDownloadClick = () => {
    setState(prev => ({ ...prev, downloadStarted: true }));
    trackUiEvent('download_started', {
      source: 'manual',
      resolution: state.settings.resolution,
      frameCount: state.activeExportFrameCount || selectedPathFrameCount,
    });
    trackUiEvent('download_clicked', {
      source: 'manual',
      resolution: state.settings.resolution,
      isPremium: state.isPremium,
      frameCount: state.activeExportFrameCount || selectedPathFrameCount,
      attempt_id: state.activeExportAttemptId,
      export_id: state.activeExportAttemptId,
    });
  };

  const remainingExports = state.entitlement?.freeExportsRemaining ?? 0;
  const freeUsed = state.entitlement?.upgradeRequired ?? false;
  const collectEmail = needEmail;
  const validEmail = isValidAccountEmail(state.userEmail);
  const selectedPath = state.prototypePaths.find(path => path.id === state.selectedPathId) || null;
  const selectedPathFrameCount = selectedPath?.frameCount || state.frameCount;
  const hasMultiplePaths = state.prototypePaths.length > 1;
  const needsPathSelection = state.pathSelectionRequired && !selectedPath;
  const hasAutoSelectedPath = state.pathSelectionRequired && Boolean(selectedPath);
  const needsLargePathWarning = selectedPathFrameCount >= 25
    || selectedPath?.preflight?.status === 'long_path'
    || selectedPath?.preflight?.status === 'split_recommended';
  const completedExportFrameCount = state.activeExportFrameCount || selectedPathFrameCount;
  const showLargeFlowPassOffer = !state.isPremium && state.largeFlowPassAvailable;
  const experimentPrimaryPlan: CheckoutPlan = getExperimentPrimaryPlan(
    state.primaryOffer,
    showLargeFlowPassOffer,
  );
  // Ask after every free user's first successful export. This used to wait for
  // the server's export counter, so when counting broke (Sept–Dec 2026) the
  // prompt reached 0 of 142 exporters. The success screen is proof enough.
  const shouldShowReview = !state.isPremium;
  // The checkout question replaces the review prompt while it is showing.
  const reviewPromptVisible = state.stage === 'complete' && shouldShowReview && reviewFeedback !== 'dismissed' && !collectEmail && !checkoutFeedback;
  useEffect(() => {
    if (!reviewPromptVisible || !state.videoUrl || reviewPromptTrackedRef.current === state.videoUrl) return;
    reviewPromptTrackedRef.current = state.videoUrl;
    trackUiEvent('review_prompt_shown', {
      trigger: 'success_screen',
      frameCount: completedExportFrameCount,
      attempt_id: state.activeExportAttemptId,
    });
  }, [reviewPromptVisible, state.videoUrl]);
  const isOneTimeAccess = state.entitlement?.billingAccessKind === 'one_time_access';
  const accessEndLabel = formatAccessEnd(state.entitlement?.currentPeriodEnd);

  const plan = state.isPremium ? 'pro' : 'free';
  const estimatedDurationSeconds = selectedPath?.estimatedDuration || selectedPathFrameCount * 2;
  const estimatedDuration = `${estimatedDurationSeconds} sec`;
  const allowanceCopy = state.entitlement
    ? getRemainingExportsCopy(remainingExports, plan)
    : state.entitlementError
      ? 'Allowance unavailable'
      : 'Checking allowance…';
  const summaryCopy = getExportSummaryCopy({
    plan,
    resolution: state.settings.resolution,
    format: state.settings.format,
    estimatedDuration,
  });
  const basePrimaryAction = getPrimaryActionModel({
    plan,
    resolution: state.settings.resolution,
    remainingExports: state.entitlement ? remainingExports : null,
    flowReady: state.hasPrototype,
    isExporting: state.stage === 'exporting',
    isCheckoutPending: state.checkoutState === 'opening',
    hasPreviousExport: Boolean(state.savedExport),
  });
  const progressModel = getExportProgressModel(state.progress.percent);
  const baseErrorModel = state.error ? getRecoverableErrorModel(state.error) : null;
  const errorModel = baseErrorModel
    ? state.checkoutState === 'error'
      ? {
          ...baseErrorModel,
          title: 'Checkout could not be opened',
          message: 'No charge was made. Check your connection and try again.',
          reassurance: 'Your selected flow and settings are still available.',
          primaryAction: 'Try again' as const,
          secondaryAction: null,
        }
      : state.restoreState === 'error' && restoreInProgressRef.current
        ? {
            ...baseErrorModel,
            title: 'Purchase could not be restored',
            message: getRestoreResultModel('failed').message,
            reassurance: 'Your selected flow and settings are still available.',
            primaryAction: 'Try again' as const,
            secondaryAction: null,
          }
        : baseErrorModel
    : null;
  const hasBlockingFlowError = errorModel?.code === 'invalid-flow' || errorModel?.code === 'unsupported-content';
  const primaryActionBase = hasBlockingFlowError
    ? {
        label: 'Review flow',
        supportingText: 'Refresh after checking the affected connections or frame.',
        intent: 'refresh' as const,
        disabled: false,
      }
    : needsPathSelection
      ? {
          label: 'Choose a connected path',
          supportingText: 'Select one connected route before exporting.',
          intent: 'choose-path' as const,
          disabled: false,
        }
      : basePrimaryAction;
  const conversionPrimaryPlan: CheckoutPlan = primaryActionBase.intent === 'upgrade' && freeUsed && showLargeFlowPassOffer
    ? 'large_export'
    : experimentPrimaryPlan;
  const wantsPaidResolution = getResolutionSelection(state.settings.resolution, plan).requiresUpgrade;
  const primaryAction = primaryActionBase.intent === 'upgrade' && conversionPrimaryPlan === 'large_export'
    ? {
        ...primaryActionBase,
        label: wantsPaidResolution
          ? `Get clean ${state.settings.resolution} — ${state.largeFlowPassLabel}`
          : `Buy Project Pass — ${state.largeFlowPassLabel}`,
        supportingText: `One-time payment · ${state.largeFlowPassAccessDays} days of unlimited HD/4K exports · No watermark`,
      }
    : primaryActionBase.intent === 'upgrade'
      ? {
          ...primaryActionBase,
          label: 'Start Studio',
          supportingText: `${PRO_PRICE_MONTHLY_DISPLAY} for recurring client-ready review workflows.`,
        }
      : primaryActionBase;
  // Picking HD must not be a dead end for someone who came for the free export.
  const offerFreeExport = primaryAction.intent === 'upgrade' && wantsPaidResolution && !freeUsed && remainingExports > 0;
  const usesSavedPath = Boolean(selectedPath) && state.savedExport?.selectedPathId === selectedPath?.id;
  const selectedStartName = selectedPath?.startNodeName || null;
  const selectedEndName = selectedPath?.endNodeName || null;
  const resolutionLabel = state.outputWidth && state.outputHeight
    ? `${state.outputWidth} × ${state.outputHeight}`
    : state.settings.resolution;
  const fileSizeLabel = state.fileSizeBytes
    ? state.fileSizeBytes >= 1024 * 1024
      ? `${(state.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(state.fileSizeBytes / 1024))} KB`
    : null;
  const elapsedLabel = elapsedSeconds < 60
    ? `${elapsedSeconds}s`
    : `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s`;
  const selectedFormatLabel = getFormatLabel(state.settings.format);
  const progressDetail = state.progress.stage.toLowerCase().includes('retrying')
    ? 'Using a safer compatibility profile. Your original settings are preserved.'
    : progressModel.currentStage.id === 'preparing'
      ? 'Collecting the selected connected frames.'
      : progressModel.currentStage.id === 'rendering'
        ? 'Applying supported transitions between frames.'
        : progressModel.currentStage.id === 'encoding'
          ? `Packaging the walkthrough as ${selectedFormatLabel}.`
          : 'Preparing your file for download.';

  const openPathChooser = () => {
    const chooser = document.getElementById('path-chooser') as HTMLDetailsElement | null;
    if (!chooser) return;
    lastSetupInteractionRef.current = 'path_chooser';
    trackUiEvent('path_selection_prompted', {
      pathCount: state.prototypePaths.length,
      frameCount: state.frameCount,
    });
    chooser.open = true;
    chooser.scrollIntoView({ block: 'nearest' });
  };

  const handlePrimaryAction = () => {
    if (primaryAction.intent === 'export') handleExport();
    if (primaryAction.intent === 'upgrade') {
      handleOpenCheckout(
        conversionPrimaryPlan === 'large_export' ? 'large_flow_pass' : freeUsed ? 'free_limit_paywall' : 'upsell_card',
        conversionPrimaryPlan,
      );
    }
    if (primaryAction.intent === 'choose-path') openPathChooser();
    if (primaryAction.intent === 'refresh') handleScanPrototype();
  };

  const handleReviewDismiss = () => {
    setReviewFeedback('dismissed');
    trackUiEvent('review_feedback_not_yet', {
      frameCount: completedExportFrameCount,
      attempt_id: state.activeExportAttemptId,
    });
  };

  const handleErrorPrimary = () => {
    if (state.entitlementError) return handleRetryEntitlement();
    if (state.checkoutState === 'error') {
      return handleOpenCheckout(
        upgradePlanRef.current === 'large_export' ? 'large_flow_pass' : 'upsell_card',
        upgradePlanRef.current,
      );
    }
    if (state.restoreState === 'error') return handleStartRestorePurchase();
    if (errorModel?.primaryAction === 'Review flow') return handleScanPrototype();
    handleExport();
  };

  const resetForAnotherExport = () => {
    trackUiEvent('export_another_clicked', {
      source: 'success_screen',
      previous_export_id: state.activeExportAttemptId,
    });
    releaseExportRequest();
    setReviewFeedback('unasked');
    setState(prev => ({
      ...prev,
      stage: 'setup',
      videoUrl: null,
      downloadFilename: null,
      shareUrl: null,
      ownerShareUrl: null,
      shareState: 'idle',
      outputWidth: null,
      outputHeight: null,
      deliveryProfile: null,
      outputEncoder: null,
      fileSizeBytes: null,
      activeExportAttemptId: null,
      exportStartedAt: null,
      downloadStarted: false,
      notice: null,
    }));
    if (pageChangedRef.current) {
      pageChangedRef.current = false;
      handleScanPrototype('page_change');
    }
  };

  const exportDetails = [
    state.downloadFilename || `ProtoVid export.${state.settings.format}`,
    `Approx. ${estimatedDurationSeconds} sec`,
    `${completedExportFrameCount} ${pluralize(completedExportFrameCount, 'frame')}`,
    resolutionLabel,
    state.isPremium ? 'No watermark' : 'ProtoVid watermark',
    fileSizeLabel,
  ].filter(Boolean).join(' · ');

  const handleCopyExportDetails = async () => {
    trackUiEvent('copy_export_details_clicked', {
      source: 'success_screen',
      export_id: state.activeExportAttemptId,
    });
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(exportDetails);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = exportDetails;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      }
      setState(prev => ({ ...prev, notice: 'Export details copied.' }));
    } catch (_error) {
      setState(prev => ({ ...prev, notice: `Could not copy automatically. Your ${selectedFormatLabel} is still ready to download.` }));
    }
  };

  const copyText = async (value: string) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = value;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  };

  const handleCreateShareLink = async () => {
    if (!state.videoUrl || state.shareState === 'creating') return;
    if (state.settings.format !== 'mp4') {
      setState(prev => ({ ...prev, notice: 'Review links currently support MP4 exports. Download this file or switch to MP4 to send a review link.' }));
      return;
    }
    const experimentVariant = getShareExperimentVariant(state.anonymousId);

    trackUiEvent('share_clicked', {
      source: 'success_screen',
      resolution: state.settings.resolution,
      frameCount: state.activeExportFrameCount || state.frameCount,
    });
    trackUiEvent('review_invite_experiment_exposed', {
      source: 'success_screen',
      variant: experimentVariant,
    });
    trackUiEvent('client_review_link_clicked', { source: 'success_screen' });

    if (state.shareUrl) {
      try {
        await copyText(state.shareUrl);
        setState(prev => ({ ...prev, notice: 'Share link copied.' }));
        trackUiEvent('share_link_copied', { source: 'success_screen', reused: true, variant: experimentVariant });
      } catch (_error) {
        setState(prev => ({ ...prev, notice: 'Share link ready. Copy it from the browser address bar.' }));
      }
      return;
    }

    setState(prev => ({ ...prev, shareState: 'creating', notice: null }));
    trackUiEvent('share_link_requested', {
      source: 'success_screen',
      resolution: state.settings.resolution,
      frameCount: state.activeExportFrameCount || state.frameCount,
      isPremium: state.isPremium,
      fileSizeBytes: state.fileSizeBytes,
    });

    try {
      const videoResponse = await fetch(state.videoUrl);
      if (!videoResponse.ok) throw new Error('The exported file is no longer available.');
      const video = await videoResponse.blob();
      const response = await fetch(`${BACKEND_URL}/api/shares`, {
        method: 'POST',
        headers: {
          'Content-Type': getFormatMime(state.settings.format),
          'x-user-email': state.userEmail.trim(),
          ...(state.anonymousId ? { 'x-anonymous-id': state.anonymousId } : {}),
          'x-filename': encodeShareHeaderValue(state.downloadFilename || `protovid-export.${state.settings.format}`),
          'x-resolution': state.settings.resolution,
          'x-frame-count': String(state.activeExportFrameCount || state.frameCount),
          ...(selectedStartName ? { 'x-start-frame-name': encodeShareHeaderValue(selectedStartName) } : {}),
          ...(selectedEndName ? { 'x-end-frame-name': encodeShareHeaderValue(selectedEndName) } : {}),
          'x-estimated-duration-seconds': String(estimatedDurationSeconds),
          'x-share-experiment-variant': experimentVariant,
        },
        body: video,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.url !== 'string') {
        throw new Error(data.error || 'Could not create a share link.');
      }

      await copyText(data.url);
      setState(prev => ({ ...prev, shareUrl: data.url, ownerShareUrl: typeof data.ownerUrl === 'string' ? data.ownerUrl : null, shareState: 'ready', notice: 'Review link copied. Invite a client or stakeholder to leave timestamped feedback.' }));
      trackUiEvent('share_link_created', { source: 'success_screen', variant: experimentVariant });
      trackUiEvent('share_link_copied', { source: 'success_screen', reused: false, variant: experimentVariant });
      // A shared link puts ProtoVid in front of reviewers who never installed it —
      // count it as a viral action so the loop is measurable.
      trackUiEvent('viral_growth_action', {
        action: 'share_link_created',
        source: 'success_screen',
        variant: experimentVariant,
      });
      trackUiEvent('review_invite_panel_shown', { source: 'success_screen', variant: experimentVariant });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not create a share link.';
      setState(prev => ({ ...prev, shareState: 'error', notice: `${message} Your ${selectedFormatLabel} is still ready to download.` }));
      trackUiEvent('share_link_failed', { source: 'success_screen', reason: message.slice(0, 120) });
    }
  };

  const handleCopyOwnerShareLink = async () => {
    if (!state.ownerShareUrl) return;
    try {
      await copyText(state.ownerShareUrl);
      setState(prev => ({ ...prev, notice: 'Private owner review link copied. Keep it for managing approval.' }));
    } catch (_error) {
      setState(prev => ({ ...prev, notice: 'Could not copy the owner link automatically.' }));
    }
  };

  const handleCopyReviewLink = async () => {
    if (!state.shareUrl) return;
    try {
      await copyText(state.shareUrl);
      setState(prev => ({ ...prev, notice: 'Review link copied.' }));
      trackUiEvent('review_invite_link_copied', { source: 'invite_panel', variant: getShareExperimentVariant(state.anonymousId) });
    } catch (_error) {
      setState(prev => ({ ...prev, notice: 'Could not copy automatically. Select the link and copy it manually.' }));
    }
  };

  const handleNativeShare = async () => {
    if (!state.shareUrl || !navigator.share) return;
    trackUiEvent('review_invite_native_share_clicked', { source: 'invite_panel', variant: getShareExperimentVariant(state.anonymousId) });
    try {
      await navigator.share({
        title: `Review ${state.downloadFilename || 'ProtoVid walkthrough'}`,
        text: 'Please review this ProtoVid walkthrough and leave timestamped feedback.',
        url: state.shareUrl,
      });
      trackUiEvent('review_invite_native_share_completed', { source: 'invite_panel', variant: getShareExperimentVariant(state.anonymousId) });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setState(prev => ({ ...prev, notice: 'Could not open the device share sheet. The review link is still ready to copy.' }));
      trackUiEvent('review_invite_native_share_failed', { source: 'invite_panel', variant: getShareExperimentVariant(state.anonymousId) });
    }
  };

  const handleEmailInvite = (email: string) => {
    if (!state.shareUrl || !email.includes('@')) return;
    const filename = state.downloadFilename || 'ProtoVid walkthrough';
    const subject = encodeURIComponent(`Review and approve ${filename}`);
    const body = encodeURIComponent(`Hi,\n\nPlease review this ProtoVid walkthrough, leave timestamped feedback, and mark whether it is approved here:\n${state.shareUrl}\n\nThanks!`);
    trackUiEvent('review_invite_email_clicked', { source: 'invite_panel', variant: getShareExperimentVariant(state.anonymousId) });
    window.location.href = `mailto:${encodeURIComponent(email)}?subject=${subject}&body=${body}`;
    setState(prev => ({ ...prev, notice: `Email invite prepared for ${email}.` }));
  };

  const handleVoiceCommand = (command: VoiceCommand, transcript: string) => {
    setVoiceTranscript(transcript);
    setVoiceError(null);

    switch (command.type) {
      case 'export':
        handleExport();
        return;
      case 'refresh':
        handleScanPrototype();
        return;
      case 'set-resolution':
        handleResolutionChange(command.resolution);
        setState(prev => ({ ...prev, notice: `Resolution set to ${command.resolution}.` }));
        return;
      case 'download': {
        const downloadLink = document.querySelector('.success-actions a[download]') as HTMLAnchorElement | null;
        if (!downloadLink || state.stage !== 'complete') {
          setState(prev => ({ ...prev, notice: 'Finish an export first, then say “download video”.' }));
          return;
        }
        handleDownloadClick();
        downloadLink.click();
        return;
      }
      case 'share':
        if (state.stage !== 'complete' || !state.videoUrl) {
          setState(prev => ({ ...prev, notice: 'Finish an export first, then say “share it”.' }));
          return;
        }
        void handleCreateShareLink();
        return;
      case 'another-export':
        resetForAnotherExport();
        return;
      case 'choose-path':
        openPathChooser();
        return;
      case 'select-path': {
        const path = state.prototypePaths[command.index];
        if (!path) {
          setState(prev => ({ ...prev, notice: `I could not find path ${command.index + 1}.` }));
          return;
        }
        handlePathChange(path.id);
        return;
      }
      case 'upgrade':
        handleOpenCheckout(
          experimentPrimaryPlan === 'large_export' ? 'large_flow_pass' : freeUsed ? 'free_limit_paywall' : 'upsell_card',
          experimentPrimaryPlan,
        );
        return;
      case 'close':
        handleClosePlugin();
        return;
      case 'help':
        setState(prev => ({
          ...prev,
          notice: 'Try “refresh flow”, “set resolution to 1080p”, “export video”, “download video”, or “share it”.',
        }));
        return;
    }
  };

  voiceCommandHandlerRef.current = handleVoiceCommand;

  const stopVoiceListening = () => {
    const recognition = voiceRecognitionRef.current;
    voiceRecognitionRef.current = null;
    if (recognition) {
      try {
        recognition.stop();
      } catch (_error) {
        // Recognition may already have ended.
      }
    }
    setVoiceStatus('idle');
    setVoiceError(null);
  };

  const startVoiceListening = () => {
    if (voiceStatus === 'listening' || voiceStatus === 'processing') {
      stopVoiceListening();
      return;
    }

    const Recognition = getVoiceRecognitionConstructor();
    if (!Recognition) {
      setVoiceStatus('unsupported');
      setVoiceError('Voice controls are not available in this Figma environment.');
      return;
    }

    const recognition = new Recognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = navigator.language || 'en-US';
    recognition.onstart = () => {
      setVoiceStatus('listening');
      setVoiceError(null);
    };
    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim() || '';
      if (!transcript) return;
      setVoiceTranscript(transcript);
      if (/\b(stop listening|cancel listening)\b/i.test(transcript)) {
        stopVoiceListening();
        return;
      }
      const command = parseVoiceCommand(transcript);
      if (!command) {
        setVoiceStatus('error');
        setVoiceError('I didn’t recognize that. Try “export video” or “set resolution to 1080p”.');
        return;
      }
      setVoiceStatus('processing');
      voiceCommandHandlerRef.current(command, transcript);
    };
    recognition.onerror = (event) => {
      const message = event.error === 'not-allowed'
        ? 'Microphone access is blocked. Allow it in Figma, then try again.'
        : event.error === 'no-speech'
          ? 'I didn’t hear a command. Try again.'
          : 'Voice input failed. Try the mic again or use the buttons.';
      setVoiceStatus('error');
      setVoiceError(message);
    };
    recognition.onend = () => {
      if (voiceRecognitionRef.current === recognition) voiceRecognitionRef.current = null;
      setVoiceStatus(current => current === 'error' ? 'error' : 'idle');
    };
    voiceRecognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (_error) {
      voiceRecognitionRef.current = null;
      setVoiceStatus('error');
      setVoiceError('Voice input could not start. Try the mic again.');
    }
  };

  const handleDismissCheckoutEmail = () => {
    trackUiEvent('checkout_email_abandoned', {
      source: upgradeSourceRef.current,
      plan: upgradePlanRef.current,
      pricingVariant: state.pricingVariant,
      offer_experiment_id: state.offerExperimentId,
      offer_experiment_variant: state.offerExperimentVariant,
      primary_offer: state.primaryOffer,
    });
    setNeedEmail(false);
    setEmailIntent('checkout');
  };

  const emailCapturePanel = collectEmail ? (
    <div class="email-capture" role="region" aria-labelledby="email-capture-heading">
      <h3 id="email-capture-heading">
        {emailIntent === 'restore'
          ? 'Restore purchase'
          : emailIntent === 'switch'
            ? 'Use another email'
            : emailIntent === 'save'
              ? 'Save your account email'
            : upgradePlanRef.current === 'large_export'
              ? 'Continue to Project Pass'
              : 'Continue to Studio'}
      </h3>
      <p>
        {emailIntent === 'restore'
          ? 'Enter the email used at checkout. We’ll check for active access.'
          : emailIntent === 'switch'
            ? 'Enter the email you want to use with ProtoVid.'
          : emailIntent === 'save'
            ? 'Save your email to track free exports and unlock faster checkout.'
          : upgradePlanRef.current === 'large_export'
            ? `${state.largeFlowPassLabel} · 7 days of unlimited clean exports, including 1080p and 4K. No subscription. Use your email to unlock and restore access.`
            : `${state.monthlyPriceLabel} · Unlimited clean exports, including 1080p and 4K. Renews monthly; cancel in Account. Use your email to unlock and restore access.`}
      </p>
      <label class="field-label" for="account-email">Email address</label>
      <input
        id="account-email"
        type="email"
        autocomplete="email"
        placeholder="you@example.com"
        value={state.userEmail}
        onInput={(event) => setState(prev => ({ ...prev, userEmail: event.currentTarget.value }))}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !validEmail) return;
          emailIntent === 'restore'
            ? handleRestorePurchase()
            : emailIntent === 'switch'
              ? handleSwitchAccount()
            : emailIntent === 'save' ? handleSaveAccountEmail() : handleOpenCheckout(upgradeSourceRef.current, upgradePlanRef.current, true);
        }}
      />
      {state.userEmail.trim() && !validEmail && <p role="status">Enter a complete email, such as you@example.com.</p>}
      <button
        class="upgrade-cta"
        type="button"
        disabled={!validEmail || state.restoreState === 'checking' || state.checkoutState === 'opening'}
        onClick={() => emailIntent === 'restore'
          ? handleRestorePurchase()
          : emailIntent === 'switch'
            ? handleSwitchAccount()
          : emailIntent === 'save' ? handleSaveAccountEmail() : handleOpenCheckout(upgradeSourceRef.current, upgradePlanRef.current, true)}
      >
        {state.restoreState === 'checking'
          ? 'Checking purchase…'
          : emailIntent === 'restore'
            ? 'Restore purchase'
            : emailIntent === 'switch'
              ? 'Use this email'
            : emailIntent === 'save'
              ? 'Save email'
            : upgradePlanRef.current === 'large_export'
              ? `Continue — ${state.largeFlowPassLabel}`
              : `Continue — ${state.monthlyPriceLabel}`}
      </button>
      {emailIntent === 'checkout' && (
        <>
          <span class="stripe-note">Review and pay securely on Stripe. No charge at this step.</span>
          <button class="text-button centered" type="button" onClick={handleDismissCheckoutEmail}>Back to plans</button>
        </>
      )}
    </div>
  ) : null;

  const accountMenu = (
    <AccountMenu
      isPro={state.isPremium}
      planLabel={isOneTimeAccess ? 'Project Pass' : undefined}
      canManage={(state.isPremium || Boolean(state.entitlement?.billingNotice)) && !isOneTimeAccess}
      onRestore={handleStartRestorePurchase}
      onUseAnotherEmail={handleStartUseAnotherEmail}
      onManage={handleOpenSubscriptionManagement}
    />
  );

  const feedback = (
    <>
      {errorModel && state.stage === 'setup' && state.hasPrototype && (
        <ErrorState
          title={errorModel.title}
          message={errorModel.message}
          reassurance={errorModel.reassurance}
          primaryLabel={state.entitlementError ? 'Try again' : errorModel.primaryAction}
          secondaryLabel={errorModel.secondaryAction}
          onPrimary={handleErrorPrimary}
          onSecondary={() => handleScanPrototype()}
        />
      )}
      {state.notice && (
        <InlineNotice
          tone={
            state.notice.startsWith('Could not copy') || state.restoreState === 'error'
              ? 'warning'
              : state.restoreState === 'success' || state.checkoutState === 'success'
              ? 'success'
              : 'info'
          }
        >
          {state.notice}
        </InlineNotice>
      )}
      {state.checkoutState === 'opening' && <InlineNotice>Opening secure checkout in your browser…</InlineNotice>}
      {state.checkoutState === 'cancelled' && !state.notice && <InlineNotice>Your flow and settings are unchanged.</InlineNotice>}
      {checkoutFeedback && (
        <CheckoutFeedbackPrompt onAnswer={handleCheckoutFeedback} onDismiss={() => handleCheckoutFeedback('dismissed')} />
      )}
    </>
  );

  return (
    <div class="app-shell">
      <AppHeader
        onClose={handleClosePlugin}
        voiceStatus={voiceStatus}
        voiceTranscript={voiceTranscript}
        voiceError={voiceError}
        onVoiceToggle={startVoiceListening}
        showUpgradePlan={!state.isPremium}
        upgradePlanLabel={conversionPrimaryPlan === 'large_export' ? 'Buy Project Pass' : 'Start Studio'}
        upgradePlanDisabled={state.checkoutState === 'opening'}
        onUpgradePlan={() => handleOpenCheckout('upsell_card', conversionPrimaryPlan)}
      />

      {state.stage !== 'loading' && state.entitlement?.billingNotice && (
        <section class="billing-notice" aria-label="Subscription billing" role="status">
          <strong>{state.entitlement.billingNotice.title}</strong>
          <p>{state.entitlement.billingNotice.message}</p>
          <button type="button" class="secondary-btn" onClick={handleOpenSubscriptionManagement}>
            {state.entitlement.billingNotice.actionLabel}
          </button>
        </section>
      )}

      {state.stage === 'loading' && (
        <main class="state-screen loading-screen" aria-busy="true" aria-labelledby="loading-heading">
          <div class="brand-loader"><img src="__PROTOVID_ICON__" alt="" /></div>
          <p class="state-eyebrow">1 · Detect</p>
          <h1 id="loading-heading">Finding your flow</h1>
          <p class="state-description" role="status" aria-live="polite">Checking this Figma page for connected frames.</p>
        </main>
      )}

      {state.stage === 'scanning' && (
        <main class="state-screen loading-screen" aria-busy="true" aria-labelledby="scanning-heading">
          <div class="brand-loader"><img src="__PROTOVID_ICON__" alt="" /></div>
          <p class="state-eyebrow">1 · Detect</p>
          <h1 id="scanning-heading">Refreshing your flow</h1>
          <p class="state-description" role="status" aria-live="polite">Following prototype connections from the selected start frame.</p>
        </main>
      )}

      {state.stage === 'checking-payment' && (
        <main class="state-screen checkout-screen" aria-busy="true" aria-labelledby="checkout-heading">
          <div class="state-icon state-icon-progress"><span /></div>
          <p class="state-eyebrow">Account</p>
          <h1 id="checkout-heading">{getCheckoutConfirmCopy(state.pendingCheckoutPlan).heading}</h1>
          <p class="state-description" role="status" aria-live="polite">{getCheckoutConfirmCopy(state.pendingCheckoutPlan).body}</p>
          <InlineNotice>Take your time. This page updates by itself, and your flow and settings are saved.</InlineNotice>
          {state.pendingCheckoutUrl && <button class="secondary-button" type="button" onClick={handleResumeCheckout}>Reopen checkout</button>}
          <button class="text-button centered" type="button" onClick={handleCancelPaymentCheck}>Back to export setup</button>
        </main>
      )}

      {state.stage === 'setup' && !state.hasPrototype && (
        <div class="screen-scroll empty-screen-wrap">
          {errorModel && (state.entitlementError || errorModel.code === 'network' || errorModel.code === 'offline') && (
            <ErrorState
              title={errorModel.title}
              message={errorModel.message}
              reassurance="Your Figma file has not been changed."
              primaryLabel="Try again"
              onPrimary={state.entitlementError ? handleRetryEntitlement : () => handleScanPrototype()}
            />
          )}
          <EmptyState unconnectedFrameCount={state.unconnectedFrameCount} connectSelection={state.connectSelection} onRefresh={() => handleScanPrototype()} onClose={handleClosePlugin} onOpenGuide={handleOpenSetupGuide} onConnectExistingFrames={() => {
            scanSourceRef.current = 'refresh';
            trackUiEvent('setup_frames_autoconnect_requested', { frameCount: state.unconnectedFrameCount, from_selection: state.connectSelection });
            setState(prev => ({ ...prev, stage: 'scanning', error: null }));
            parent.postMessage({ pluginMessage: { type: 'connect-existing-frames' } }, '*');
          }} onCreateExample={(slug, source) => {
            trackUiEvent('setup_example_selected', { source, example: slug });
            setState(prev => ({ ...prev, stage: 'scanning', error: null }));
            parent.postMessage({ pluginMessage: { type: 'create-example-prototype', data: { slug, source } } }, '*');
          }} />
          {emailCapturePanel && <SectionCard title="Account">{emailCapturePanel}</SectionCard>}
          {accountMenu}
        </div>
      )}

      {state.stage === 'setup' && state.hasPrototype && (
        <>
          <div class="screen-scroll setup-scroll">
            <main class="setup-screen">
              <h1 class="sr-only">ProtoVid export setup</h1>
              {feedback}
              {state.paymentCheckAvailable && (state.userEmail || state.pendingCheckoutSessionId) && (
                <section class="checkout-recovery" aria-label="Pending checkout">
                  {state.pendingCheckoutUrl
                    ? <div><strong>Finish checkout when ready</strong><span>Your flow, resolution, and path are saved.</span></div>
                    : <div><strong>Already paid?</strong><span>Your checkout link has expired, but a completed payment still counts.</span></div>}
                  <div class="recovery-actions">
                    {state.pendingCheckoutUrl && <button type="button" class="secondary-button" onClick={handleResumeCheckout}>Resume checkout</button>}
                    <button type="button" class="text-button" onClick={handleManualPaymentCheck}>Check payment status</button>
                  </div>
                </section>
              )}
              <FlowStatus
                frameCount={selectedPathFrameCount}
                estimatedDuration={estimatedDuration}
                allowance={isOneTimeAccess && accessEndLabel ? `Active through ${accessEndLabel}` : allowanceCopy}
                isPro={state.isPremium}
                planLabel={state.isPremium && isOneTimeAccess ? 'Project Pass' : undefined}
                startName={selectedStartName}
                endName={selectedEndName}
                hasIssue={hasBlockingFlowError}
                onRefresh={() => handleScanPrototype()}
                onChoosePath={hasMultiplePaths ? openPathChooser : undefined}
              />

              {state.frameCount === 1 && (
                <InlineNotice tone="warning">Only one frame is connected. Add another prototype connection for a walkthrough.</InlineNotice>
              )}
              {state.flowAnalysis?.mixedDimensions && (
                <InlineNotice tone="warning">Frame dimensions vary. ProtoVid will fit each frame to the selected output size.</InlineNotice>
              )}
              {state.checkoutState === 'success' && state.isPremium && !state.notice && (
                <InlineNotice tone="success">
                  {isOneTimeAccess
                    ? getPaidAccessActivatedNotice('large_export')
                    : getPaidAccessActivatedNotice('monthly')}
                </InlineNotice>
              )}
              {needsLargePathWarning && (
                <InlineNotice tone="warning">This is a very large flow. A shorter path or 720p will be more reliable.</InlineNotice>
              )}
              {hasAutoSelectedPath && (
                <InlineNotice tone="info">
                  {usesSavedPath
                    ? 'Using the route from your last export. You can pick another below.'
                    : `Your prototype has several routes. We picked one that shows ${selectedPathFrameCount} ${pluralize(selectedPathFrameCount, 'frame')}; you can pick another below.`}
                </InlineNotice>
              )}
              {state.pathEnumerationTruncated && hasAutoSelectedPath && (
                <InlineNotice tone="info">
                  This prototype has many routes; the chooser shows the safest candidates found during the scan.
                </InlineNotice>
              )}
              {selectedPath?.truncated && (
                <InlineNotice tone="warning">This path contains a loop. ProtoVid will include one complete cycle.</InlineNotice>
              )}

              {hasMultiplePaths && (
                <details id="path-chooser" class="path-chooser" open={needsPathSelection}>
                  <summary>
                    <span><strong>Connected path</strong><small>{selectedPath?.label || 'Choose a path'}</small></span>
                    <Icon name="chevron" size={15} />
                  </summary>
                  <div class="path-options">
                    {state.prototypePaths.map(path => (
                      <button
                        key={path.id}
                        type="button"
                        class={path.id === state.selectedPathId ? 'is-selected' : ''}
                        aria-pressed={path.id === state.selectedPathId}
                        onClick={() => handlePathChange(path.id)}
                      >
                        <span>{path.startNodeName || 'Start'} → {path.endNodeName || 'End'}</span>
                        <small>{path.frameCount} {pluralize(path.frameCount, 'frame')} · {path.estimatedDuration || path.frameCount * 2} sec</small>
                      </button>
                    ))}
                  </div>
                </details>
              )}

              <SectionCard title="Export setup" eyebrow="2 · Configure">
                <ResolutionSelector
                  options={getResolutionOptions(plan)}
                  value={state.settings.resolution}
                  onChange={handleResolutionChange}
                />
                <FormatSelector
                  value={state.settings.format}
                  onChange={handleFormatChange}
                  webmAvailable={webmSupported}
                />
                <ExportSummary summary={summaryCopy} />
                <TrustRow />
              </SectionCard>

              {freeUsed && !collectEmail && (
                <UpgradeChoicePanel
                  frameCount={selectedPathFrameCount}
                  estimatedDuration={estimatedDuration}
                  selectedResolution={state.settings.resolution}
                  projectPassAvailable={showLargeFlowPassOffer}
                  projectPassLabel={LARGE_FLOW_PASS_DISPLAY}
                  monthlyLabel={PRO_PRICE_MONTHLY_DISPLAY}
                  projectPassFirst={freeUsed && showLargeFlowPassOffer ? true : experimentPrimaryPlan === 'large_export'}
                  onProjectPass={() => handleOpenCheckout('free_limit_paywall', 'large_export')}
                  onMonthly={() => handleOpenCheckout('free_limit_paywall', 'monthly')}
                />
              )}

              {emailCapturePanel && <SectionCard title="Account">{emailCapturePanel}</SectionCard>}

              {accountMenu}
            </main>
          </div>
          <StickyActionBar
            action={primaryAction}
            onAction={handlePrimaryAction}
            secondaryLabel={offerFreeExport ? 'Export free in 720p instead' : undefined}
            onSecondary={offerFreeExport ? () => handleExport('720p') : undefined}
          />
        </>
      )}

      {state.stage === 'exporting' && (
        <div class="screen-scroll">
          <ProgressSteps
            model={progressModel}
            elapsed={elapsedLabel}
            frameCount={state.activeExportFrameCount || selectedPathFrameCount}
            resolution={state.settings.resolution}
            formatLabel={selectedFormatLabel}
            detail={progressDetail}
          />
        </div>
      )}

      {state.stage === 'complete' && state.videoUrl && (
        <div class="screen-scroll success-scroll">
          <main class="success-screen" aria-labelledby="success-heading">
            <div class="success-heading-row" role="status" aria-live="polite">
              <span class="notice-icon notice-icon-success"><Icon name="check" size={19} /></span>
              <div>
                <p class="state-eyebrow">4 · Download</p>
                <h1 id="success-heading">Your {selectedFormatLabel} is ready</h1>
              </div>
            </div>
            {state.downloadStarted && <InlineNotice tone="success">Your download has started.</InlineNotice>}
            {state.notice && (
              <InlineNotice tone={state.notice.startsWith('Could not copy') ? 'warning' : 'success'}>
                {state.notice}
              </InlineNotice>
            )}
            <ExportPreview url={state.videoUrl} format={state.settings.format} />
            <SuccessActions
              downloadUrl={state.videoUrl}
              filename={state.downloadFilename || `protovid-export.${state.settings.format}`}
              onDownload={handleDownloadClick}
              onAnother={resetForAnotherExport}
              onCopy={handleCopyExportDetails}
              onShare={handleCreateShareLink}
              shareState={state.shareState}
              reviewShareAvailable={state.settings.format === 'mp4'}
              anotherHint={!state.isPremium && remainingExports > 0
                ? getRemainingExportsCopy(remainingExports, 'free')
                : undefined}
            />
            {state.shareUrl && (
              <ShareInvitePanel
                shareUrl={state.shareUrl}
                onCopyLink={handleCopyReviewLink}
                onNativeShare={handleNativeShare}
                onEmailInvite={handleEmailInvite}
                nativeShareAvailable={typeof navigator !== 'undefined' && typeof navigator.share === 'function'}
              />
            )}
            {state.ownerShareUrl && (
              <button class="text-button" type="button" onClick={handleCopyOwnerShareLink}>
                Copy private owner review link
              </button>
            )}
            {state.deliveryProfile === 'fallback' && (
              <InlineNotice tone={state.isPremium && state.settings.resolution !== '720p' ? 'warning' : 'info'}>
                {state.isPremium && state.settings.resolution !== '720p'
                  ? `ProtoVid couldn't make a ${state.settings.resolution} video in this window, so this copy is ${state.outputWidth && state.outputHeight ? `${state.outputWidth} × ${state.outputHeight}` : 'smaller'} and has no transitions. Export again to retry ${state.settings.resolution}.`
                  : `This copy is ${state.outputWidth && state.outputHeight ? `${state.outputWidth} × ${state.outputHeight}` : 'smaller than usual'} without transitions, because the full-quality encoder couldn't run here. Export again to retry.`}
              </InlineNotice>
            )}
            {checkoutFeedback && (
              <CheckoutFeedbackPrompt onAnswer={handleCheckoutFeedback} onDismiss={() => handleCheckoutFeedback('dismissed')} />
            )}
            {emailCapturePanel && <SectionCard title="Account">{emailCapturePanel}</SectionCard>}
            {!state.isPremium && !collectEmail && (
              <UpgradeCard
                frameCount={completedExportFrameCount}
                monthlyLabel={state.monthlyPriceLabel.replace('/mo', '/month')}
                onMonthly={() => handleOpenCheckout('upsell_card', 'monthly')}
                projectPassLabel={showLargeFlowPassOffer ? state.largeFlowPassLabel : null}
                onProjectPass={showLargeFlowPassOffer
                  ? () => handleOpenCheckout('large_flow_pass', 'large_export')
                  : undefined}
                primaryOffer={experimentPrimaryPlan}
              />
            )}
            {reviewPromptVisible && (
              <ReviewPrompt
                onReview={handleOpenCommunityListing}
                onDismiss={handleReviewDismiss}
              />
            )}
            {showPostSuccessEmailSave && !collectEmail && (
              <PostSuccessEmailSave
                email={state.userEmail}
                validEmail={validEmail}
                onEmailChange={(value) => setState(prev => ({ ...prev, userEmail: value }))}
                onSave={handleSaveAccountEmail}
                onDismiss={handleDismissPostSuccessEmail}
              />
            )}
            <details class="file-details">
              <summary>File details<Icon name="chevron" size={14} /></summary>
              <FileSummary data={{
                filename: state.downloadFilename || `protovid-export.${state.settings.format}`,
                duration: `≈ ${estimatedDurationSeconds} sec`,
                frameCount: completedExportFrameCount,
                resolution: resolutionLabel,
                formatLabel: selectedFormatLabel,
                watermark: state.isPremium ? 'None' : 'Included',
                fileSize: fileSizeLabel,
              }} />
            </details>
            {accountMenu}
          </main>
        </div>
      )}
    </div>
  );
}

// Render app
render(<App />, document.getElementById('app')!);
