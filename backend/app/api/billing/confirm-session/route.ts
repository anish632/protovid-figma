import { NextRequest, NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { retrieveCheckoutSession, retrieveSubscription } from '@/lib/stripe';
import { getSubscription, setSubscription } from '@/lib/storage';
import { checkoutSessionConfirmationSchema, sanitizeError } from '@/lib/validation';
import { hasActivePaidEntitlement } from '@/lib/billingAccess';
import { getCheckoutEmail, getCheckoutSubscriptionUpdate, resolveCheckoutUpdate } from '@/lib/checkoutConfirmation';

/** Terminal: the session was paid, but the access it bought has ended. */
function accessEnded(error: string) {
  return NextResponse.json({ confirmed: false, code: 'access_ended', error }, { status: 410 });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { sessionId } = checkoutSessionConfirmationSchema.parse(body);
    const session = await retrieveCheckoutSession(sessionId);

    if (session.status !== 'complete' || session.payment_status !== 'paid') {
      return NextResponse.json(
        { confirmed: false, error: 'Checkout is not complete yet' },
        { status: 409 }
      );
    }

    const email = getCheckoutEmail(session);
    if (!email) {
      return NextResponse.json(
        { confirmed: false, code: 'no_email', error: 'Checkout session has no email' },
        { status: 400 }
      );
    }

    // A paid session stays "paid" forever. Re-confirming one whose subscription
    // has since ended must not switch access back on.
    if (typeof session.subscription === 'string') {
      const subscription = await retrieveSubscription(session.subscription);
      if (!['active', 'trialing'].includes(subscription.status)) {
        return accessEnded('This subscription is no longer active');
      }
    }

    const existing = await getSubscription(email);
    const update = resolveCheckoutUpdate(existing, getCheckoutSubscriptionUpdate(session));
    if (update?.currentPeriodEnd && new Date(update.currentPeriodEnd) <= new Date()) {
      // An expired pass has nothing to restore. Newer access is still confirmed.
      if (!hasActivePaidEntitlement(existing)) return accessEnded('This Project Pass has ended');
    } else if (update) {
      await setSubscription(email, update);
    }

    return NextResponse.json({ confirmed: true, email });
  } catch (error) {
    console.error('Checkout confirmation error:', error);
    const status = error instanceof Error && error.name === 'ZodError' ? 400 : 500;
    return NextResponse.json(
      { confirmed: false, error: sanitizeError(error) },
      { status }
    );
  }
}
