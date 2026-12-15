/**
 * The plans ProtoVid sells: the single source for prices, access terms and
 * identifiers, shared by the backend and the Figma plugin (which imports this
 * file, so keep it free of imports).
 *
 * Code names follow the product: Free, Project Pass, Studio. The
 * `checkoutPlan`, `variantId` and `tier` values are wire formats used by
 * checkout requests, Stripe metadata, saved plugin state and historical
 * analytics. Installed plugins depend on them, so they keep their legacy
 * spellings ("large_export" is the Project Pass, "pro" is Studio) and are
 * mapped here rather than renamed.
 */

export const FREE = {
  name: 'Free',
  resolution: '720p',
  watermark: true,
  // Production overrides this with PROTOVID_FREE_EXPORT_LIMIT.
  defaultExportLimit: 1,
} as const;

export const PROJECT_PASS = {
  name: 'Project Pass',
  checkoutPlan: 'large_export',
  variantId: 'large_flow_pass',
  priceCents: 400,
  priceLabel: '$4 once',
  accessDays: 7,
} as const;

export const STUDIO = {
  name: 'Studio',
  tier: 'pro',
  monthly: { checkoutPlan: 'monthly', variantId: 'studio_monthly', priceCents: 500, priceLabel: '$5/mo' },
  yearly: { checkoutPlan: 'yearly', variantId: 'studio_yearly', priceCents: 5000, priceLabel: '$50/yr' },
} as const;

/** Resolutions that need a paid plan (Project Pass or Studio). */
export const PAID_RESOLUTIONS = ['1080p', '4K'] as const;

export const CHECKOUT_PLANS = [
  PROJECT_PASS.checkoutPlan,
  STUDIO.monthly.checkoutPlan,
  STUDIO.yearly.checkoutPlan,
] as const;

export type CheckoutPlan = (typeof CHECKOUT_PLANS)[number];
