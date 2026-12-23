import type Stripe from 'stripe';
import type { Subscription } from './storage';
import { getBillingAccessType } from './billingAccess';
import { LARGE_FLOW_PASS_ACCESS_DAYS } from './plans';

type CheckoutLike = Pick<
  Stripe.Checkout.Session,
  'id' | 'customer' | 'customer_details' | 'customer_email' | 'metadata' | 'subscription'
> & { created?: number };

const DAY_MS = 24 * 60 * 60 * 1000;

export function getCheckoutEmail(session: CheckoutLike): string | null {
  return (
    session.customer_details?.email ||
    session.customer_email ||
    session.metadata?.email ||
    null
  );
}

export function getCheckoutSubscriptionUpdate(session: CheckoutLike): Partial<Subscription> {
  if (session.metadata?.offer_type === 'large_flow_pass') {
    const parsedDays = Number.parseInt(session.metadata.access_days || '', 10);
    const accessDays = Number.isFinite(parsedDays) && parsedDays > 0
      ? parsedDays
      : LARGE_FLOW_PASS_ACCESS_DAYS;
    // Confirmation can run again long after payment (success-page reload, plugin
    // recovery), so it must not restart the pass. Stripe sessions can be paid for
    // at most 24 hours after creation, which bounds the latest possible start.
    const latestStart = session.created ? session.created * 1000 + DAY_MS : Infinity;
    const accessStart = Math.min(Date.now(), latestStart);
    const currentPeriodEnd = new Date(accessStart + accessDays * DAY_MS).toISOString();

    return {
      tier: 'pro',
      status: 'active',
      stripeCustomerId: typeof session.customer === 'string' ? session.customer : undefined,
      // A Project Pass is a one-time payment. Explicitly clear a stale
      // recurring ID when an account previously had a subscription.
      stripeSubscriptionId: undefined,
      currentPeriodEnd,
    };
  }

  return {
    tier: 'pro',
    status: 'active',
    stripeCustomerId: typeof session.customer === 'string' ? session.customer : undefined,
    stripeSubscriptionId: typeof session.subscription === 'string' ? session.subscription : undefined,
    currentPeriodEnd: undefined,
  };
}

/**
 * The write a completed checkout should make, or null when the account must be
 * left alone: a replayed Project Pass never replaces a live subscription or
 * access that already lasts longer.
 */
export function resolveCheckoutUpdate(
  existing: Subscription,
  update: Partial<Subscription>,
): Partial<Subscription> | null {
  if (update.stripeSubscriptionId || !update.currentPeriodEnd) return update;
  const existingAccess = getBillingAccessType(existing);
  if (existingAccess === 'subscription') return null;
  if (
    existingAccess === 'one_time_access' &&
    (!existing.currentPeriodEnd || new Date(existing.currentPeriodEnd) >= new Date(update.currentPeriodEnd))
  ) return null;
  return update;
}

export function getCheckoutEventMetadata(
  session: CheckoutLike,
  source: 'stripe_success_redirect' | 'stripe_webhook',
  event?: string
): Record<string, string | null> {
  return {
    source,
    event: event || null,
    stripe_session_id: session.id,
    stripe_subscription_id: typeof session.subscription === 'string' ? session.subscription : null,
    pricing_variant: session.metadata?.pricing_variant || null,
    price_label: session.metadata?.price_label || null,
    amount_cents: session.metadata?.amount_cents || null,
    offer_type: session.metadata?.offer_type || null,
    access_days: session.metadata?.access_days || null,
    offer_experiment_id: session.metadata?.offer_experiment_id || null,
    offer_experiment_variant: session.metadata?.offer_experiment_variant || null,
    primary_offer: session.metadata?.primary_offer || null,
    pricing_page_experiment_id: session.metadata?.pricing_page_experiment_id || null,
    pricing_page_experiment_variant: session.metadata?.pricing_page_experiment_variant || null,
    ...(session.metadata?.anonymousId ? { anonymousId: session.metadata.anonymousId } : {}),
    ...Object.fromEntries(
      [
        'utm_source', 'utm_medium', 'utm_campaign', 'utm_content',
        'first_utm_source', 'first_utm_medium', 'first_utm_campaign', 'first_utm_content',
      ].flatMap((key) => {
        const value = session.metadata?.[`attribution_${key}`];
        return value ? [[key, value]] : [];
      }),
    ),
  };
}
