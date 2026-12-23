// Prices, terms and plan identifiers come from the shared catalog in the
// backend; this file only adds the plugin's copy.
import { FREE, PAID_RESOLUTIONS, PROJECT_PASS, STUDIO } from '../backend/lib/planCatalog';

export const FREE_PLAN = {
  name: FREE.name,
  price: '$0',
  exports: FREE.defaultExportLimit,
  resolution: FREE.resolution,
  watermark: FREE.watermark,
  features: ['1 export per month', '720p resolution', 'Watermarked videos']
} as const;

export const PRO_PLAN = {
  name: STUDIO.name,
  price: STUDIO.monthly.priceLabel,
  priceDisplay: STUDIO.monthly.priceLabel,
  priceCents: STUDIO.monthly.priceCents,
  exports: 'unlimited',
  resolution: 'HD & 4K',
  watermark: false,
  features: ['Your review links stay live for a full year', 'Review rooms keep collecting client comments', 'Unlimited HD & 4K exports, no watermark', 'Unlimited reviewers', 'Re-export anytime after a design change']
} as const;

export const LARGE_FLOW_PASS = {
  // Keep the legacy export name for compatibility with saved checkout state.
  // The customer-facing offer is intentionally job-based, not frame-based.
  name: PROJECT_PASS.name,
  price: PROJECT_PASS.priceLabel,
  priceDisplay: PROJECT_PASS.priceLabel,
  priceCents: PROJECT_PASS.priceCents,
  accessDays: PROJECT_PASS.accessDays,
  frameThreshold: 1,
  features: ['7 days of unlimited exports', 'HD & 4K resolution', 'No watermark', 'No subscription']
} as const;

// Legacy exports for backward compatibility
export const PRO_PRICE_MONTHLY_DISPLAY = PRO_PLAN.priceDisplay;
export const PRO_PRICE_MONTHLY_CENTS = PRO_PLAN.priceCents;
export const LARGE_FLOW_PASS_DISPLAY = LARGE_FLOW_PASS.priceDisplay;
export const LARGE_FLOW_PASS_CENTS = LARGE_FLOW_PASS.priceCents;
export const LARGE_FLOW_PASS_ACCESS_DAYS = LARGE_FLOW_PASS.accessDays;
export const LARGE_FLOW_FRAME_THRESHOLD = LARGE_FLOW_PASS.frameThreshold;
export const FREE_RESOLUTION = FREE.resolution;
export const PRO_RESOLUTIONS = PAID_RESOLUTIONS;

export const PRO_UPGRADE_COPY = {
  upsellHeadline: 'Keep your work live for clients',
  upsellBody: 'Studio keeps every review link and its comments live for a full year — not 30 days — so delivered work keeps working while you iterate. Plus HD/4K and no watermark.',
  upsellCta: `Start Studio`,
  upsellSubtext: `Just ${PRO_PLAN.priceDisplay}. Manage billing securely in Stripe.`,
  limitHeadline: 'You’ve hit the free limit',
  limitBody: 'Keep exporting now with Studio, or wait for your next free cycle if you only need the watermarked proof.',
  limitCta: `Start Studio`,
  limitSubtext: `Just ${PRO_PLAN.priceDisplay}. No watermark, no extra setup.`,
  emailHelper: 'Enter your email to attach Studio to this creator account and continue immediately.',
  stripeHelper: 'Secure checkout powered by Stripe. Pay by card with or without Link.',
  trialHelper: 'No trial. You can cancel anytime from Stripe.',
  socialProof: 'Built for designers turning prototype walkthroughs into product decisions',
  largeFlowHeadline: 'Finish this project without a subscription',
  largeFlowBody: 'Use HD/4K, remove the watermark, and iterate freely for one project deadline.',
  largeFlowPassCta: 'Buy Project Pass',
  largeFlowPassSubtext: `${LARGE_FLOW_PASS.priceDisplay}. Unlimited exports for ${LARGE_FLOW_PASS.accessDays} days.`,
  valueProps: {
    unlimitedExports: 'Unlimited prototype exports',
    hdQuality: 'HD & 4K resolution options',
    noWatermark: 'Clean, professional videos',
    clientReady: 'Perfect for stakeholder decisions',
    unlimitedReviewers: 'Invite clients and stakeholders without paid seats',
    reviewRooms: 'Review links and comments stay live for a full year'
  }
} as const;
