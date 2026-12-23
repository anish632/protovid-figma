import { isInBillingGrace, type BillingState } from './billingState';
import { FREE, PAID_RESOLUTIONS, PROJECT_PASS, STUDIO } from './planCatalog';

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt((value || '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const FREE_TIER_EXPORT_LIMIT = parsePositiveInteger(
  process.env.PROTOVID_FREE_EXPORT_LIMIT,
  FREE.defaultExportLimit
);

export const FREE_TIER_EXPERIMENT_ID =
  process.env.PROTOVID_FREE_TIER_EXPERIMENT_ID?.trim() || 'one_export_v1';

// Prices and terms live in planCatalog.ts. These aliases keep the names the
// backend already imports: PRO_* is Studio, LARGE_FLOW_PASS_* is Project Pass.
export const PRO_PRICE_MONTHLY_DISPLAY = STUDIO.monthly.priceLabel;
export const PRO_PRICE_MONTHLY_CENTS = STUDIO.monthly.priceCents;
export const PRO_PRICE_YEARLY_DISPLAY = STUDIO.yearly.priceLabel;
export const PRO_PRICE_YEARLY_CENTS = STUDIO.yearly.priceCents;
export const LARGE_FLOW_PASS_DISPLAY = PROJECT_PASS.priceLabel;
export const LARGE_FLOW_PASS_CENTS = PROJECT_PASS.priceCents;
export const LARGE_FLOW_PASS_ACCESS_DAYS = PROJECT_PASS.accessDays;
export const FREE_RESOLUTION = FREE.resolution;
export const PRO_RESOLUTIONS = PAID_RESOLUTIONS;

export const PRO_TIER_EXPORT_LIMIT = 999;

export function isPremiumSubscription(input: {
  tier: 'free' | 'pro';
  status: 'active' | 'canceled' | 'past_due' | 'trialing';
  currentPeriodEnd?: string;
  stripeSubscriptionId?: string;
  billingState?: BillingState | null;
}, now = new Date()): boolean {
  if (input.status === 'past_due' && input.stripeSubscriptionId
    && input.billingState?.subscriptionId === input.stripeSubscriptionId
    && isInBillingGrace(input.billingState, now)) return true;
  // Must be Pro tier and active/trialing status
  if (input.tier !== 'pro' || !['active', 'trialing'].includes(input.status)) {
    return false;
  }

  // If it's a manual grant (no Stripe subscription), check expiration
  if (!input.stripeSubscriptionId && input.currentPeriodEnd) {
    const endDate = new Date(input.currentPeriodEnd);
    return endDate > now; // Only valid if not expired
  }

  // For Stripe subscriptions, trust the status
  return true;
}

export function getFreeExportsRemaining(exportsThisMonth: number): number {
  return Math.max(0, FREE_TIER_EXPORT_LIMIT - exportsThisMonth);
}
