import { NextRequest, NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { retrieveCheckoutSession, retrieveSubscription } from '@/lib/stripe';
import { setSubscription } from '@/lib/storage';
import { checkoutSessionConfirmationSchema, sanitizeError } from '@/lib/validation';
import { getCheckoutEmail, getCheckoutSubscriptionUpdate } from '@/lib/checkoutConfirmation';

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
        { confirmed: false, error: 'Checkout session has no email' },
        { status: 400 }
      );
    }

    // A paid session stays "paid" forever. Re-confirming one whose subscription
    // has since ended must not switch access back on.
    if (typeof session.subscription === 'string') {
      const subscription = await retrieveSubscription(session.subscription);
      if (!['active', 'trialing'].includes(subscription.status)) {
        return NextResponse.json(
          { confirmed: false, error: 'This subscription is no longer active' },
          { status: 410 }
        );
      }
    }

    await setSubscription(email, getCheckoutSubscriptionUpdate(session));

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
