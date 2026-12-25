// Shape of the plugin UI's state, and the checkout identifiers it uses.
import type { EntitlementResponse } from '../entitlement';
import type { ExportFormat, Resolution } from '../uiModel';
import type { ExportEncoder } from '../encoder';
import type { PROJECT_PASS, STUDIO } from '../../backend/lib/planCatalog';

export interface AppState {
  stage: 'loading' | 'setup' | 'scanning' | 'exporting' | 'complete' | 'checking-payment';
  hasPrototype: boolean;
  frameCount: number;
  unconnectedFrameCount: number;
  /** The connect button will use the frames selected on the canvas. */
  connectSelection: boolean;
  prototypePaths: PrototypePath[];
  selectedPathId: string;
  pathSelectionRequired: boolean;
  pathEnumerationTruncated: boolean;
  activeExportFrameCount: number;
  activeExportAttemptId: string | null;
  entitlement: EntitlementResponse | null;
  anonymousId: string | null;
  projectId: string | null;
  entitlementError: boolean;
  isPremium: boolean;
  userEmail: string;
  paymentCheckAvailable: boolean;
  pricingVariant: string;
  monthlyPriceLabel: string;
  monthlyAmountCents: number;
  pricingLoadedEmail: string;
  largeFlowPassAvailable: boolean;
  largeFlowPassLabel: string;
  largeFlowPassAmountCents: number;
  largeFlowPassAccessDays: number;
  offerExperimentId: string;
  offerExperimentVariant: 'pro_first' | 'project_pass_first';
  primaryOffer: 'monthly' | 'large_export';
  pendingCheckoutUrl: string;
  pendingCheckoutEmail: string;
  pendingCheckoutPlan: 'monthly' | 'large_export' | '';
  pendingCheckoutSessionId: string;
  trialExpired: boolean;
  daysSinceFirstExport: number | null;
  settings: {
    resolution: '720p' | '1080p' | '4K';
    format: ExportFormat;
    showCursor: boolean;
  };
  progress: {
    stage: string;
    percent: number;
  };
  error: string | null;
  notice: string | null;
  videoUrl: string | null;
  downloadFilename: string | null;
  shareUrl: string | null;
  ownerShareUrl: string | null;
  shareState: 'idle' | 'creating' | 'ready' | 'error';
  outputWidth: number | null;
  outputHeight: number | null;
  deliveryProfile: 'requested' | 'fallback' | null;
  outputEncoder: ExportEncoder | null;
  fileSizeBytes: number | null;
  exportStartedAt: number | null;
  downloadStarted: boolean;
  checkoutState: 'idle' | 'opening' | 'pending' | 'success' | 'cancelled' | 'error';
  restoreState: 'idle' | 'checking' | 'success' | 'error';
  flowAnalysis: FlowAnalysis | null;
  savedExport: SavedExportInfo | null;
}

export interface SavedExportInfo {
  settings: {
    resolution: Resolution;
    format: ExportFormat;
    showCursor: boolean;
  };
  selectedPathId?: string;
  selectedPathFrameIds?: string[];
  lastSuccessfulExportAt: string;
  lastSuccessfulExportId: string;
}

export interface PrototypePath {
  id: string;
  frameIds: string[];
  frameCount: number;
  startNodeId: string;
  endNodeId: string;
  startNodeName?: string | null;
  endNodeName?: string | null;
  label: string;
  estimatedDuration?: number;
  preflight?: {
    status: 'ready' | 'long_path' | 'split_recommended';
    message: string | null;
  };
  truncated?: boolean;
  truncationReason?: 'cycle' | null;
  reliabilityHint?: string;
}

export interface FlowAnalysis {
  totalFrames?: number;
  estimatedDuration?: number;
  hasTransitions?: boolean;
  pathCount?: number;
  pathSelectionRequired?: boolean;
  maxPathFrameCount?: number;
  pathEnumerationTruncated?: boolean;
  mixedDimensions?: boolean;
}

export type UpgradeSource = 'upsell_card' | 'free_limit_paywall' | 'large_flow_pass';
export type CheckoutPlan = typeof PROJECT_PASS.checkoutPlan | typeof STUDIO.monthly.checkoutPlan;
