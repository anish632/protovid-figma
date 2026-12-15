// Confirms a Stripe payment after checkout opens (by session, then by account
// email) and, when a checkout comes back unpaid, asks once what stopped it.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { TrackedEventType } from '../../backend/lib/analyticsEvents';
import { BACKEND_URL } from '../config';
import type { CheckoutAbandonReason } from '../uiComponents';
import { getPaidAccessActivatedNotice } from '../uiModel';
import type { AppState, CheckoutPlan } from './state';

type Ref<T> = { current: T };

export type TrackUiEvent = (
  eventType: TrackedEventType,
  metadata?: Record<string, string | number | boolean | null>,
  options?: { dedupeByExport?: boolean },
) => void;

interface CheckoutFlowDeps {
  setState: (update: (prev: AppState) => AppState) => void;
  stateRef: Ref<AppState>;
  trackUiEvent: TrackUiEvent;
  upgradePlanRef: Ref<CheckoutPlan>;
  checkoutReturnStageRef: Ref<AppState['stage']>;
}

export interface CheckoutFeedback {
  plan: CheckoutPlan;
  trigger: 'back_to_setup' | 'poll_timeout';
}

export function useCheckoutFlow({ setState, stateRef, trackUiEvent, upgradePlanRef, checkoutReturnStageRef }: CheckoutFlowDeps) {
  const pollTimerRef = useRef<number | null>(null);
  const pollGenerationRef = useRef(0);
  const checkoutFeedbackAskedRef = useRef<string | null>(null);
  const [checkoutFeedback, setCheckoutFeedback] = useState<CheckoutFeedback | null>(null);

  // Stop polling on unmount
  useEffect(() => () => {
    pollGenerationRef.current += 1;
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
  }, []);

  const startPaymentPolling = (email: string, plan: CheckoutPlan | '' = '', sessionId = '') => {
    stopPaymentPolling();
    const pollGeneration = pollGenerationRef.current;
    const confirmedPlan: CheckoutPlan = plan === 'large_export' ? 'large_export' : 'monthly';

    setState(prev => ({ ...prev, stage: 'checking-payment', checkoutState: 'pending' }));
    trackUiEvent('payment_poll_started', {
      source: sessionId ? 'session_confirm' : 'plugin_poll',
      plan: confirmedPlan,
    }, { dedupeByExport: true });

    let attempts = 0;
    const maxAttempts = 20; // 20 * 3s = 60s
    let requestInFlight = false;
    let timerId: number | null = null;

    const finishCurrentPoll = () => {
      if (pollGenerationRef.current !== pollGeneration) return false;
      pollGenerationRef.current += 1;
      if (timerId !== null) clearInterval(timerId);
      if (pollTimerRef.current === timerId) pollTimerRef.current = null;
      return true;
    };

    const settlePaymentConfirmed = (confirmedEmail: string, source: string) => {
      if (!finishCurrentPoll()) return;
      setCheckoutFeedback(null);
      trackUiEvent('payment_completed', { source, plan: confirmedPlan });
      trackUiEvent('payment_confirmed', { source, plan: confirmedPlan });
      setState(prev => ({
        ...prev,
        stage: 'setup',
        isPremium: true,
        userEmail: confirmedEmail || prev.userEmail,
        error: null,
        paymentCheckAvailable: false,
        pendingCheckoutUrl: '',
        pendingCheckoutEmail: '',
        pendingCheckoutPlan: '',
        pendingCheckoutSessionId: '',
        checkoutState: 'success',
        notice: getPaidAccessActivatedNotice(confirmedPlan),
      }));
      // Notify plugin code so it persists the account email and entitlement.
      parent.postMessage({
        pluginMessage: { type: 'validate-license', data: { licenseKey: confirmedEmail } }
      }, '*');
    };

    timerId = window.setInterval(async () => {
      if (pollGenerationRef.current !== pollGeneration || requestInFlight) return;

      requestInFlight = true;
      attempts++;

      try {
        // Prefer sessionId confirmation: it works even when we never collected an
        // email up front (Stripe captured it on the hosted checkout page).
        if (sessionId) {
          const response = await fetch(`${BACKEND_URL}/api/billing/confirm-session`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId })
          });
          if (pollGenerationRef.current !== pollGeneration) return;
          if (response.ok) {
            const data = await response.json();
            const confirmedEmail = typeof data.email === 'string' ? data.email : '';
            if (data.confirmed && confirmedEmail) {
              settlePaymentConfirmed(confirmedEmail, 'session_confirm');
              return;
            }
          }
        }

        // Email fallback: returning buyers, or checkouts resumed without a
        // sessionId, are still detected by validating the known account email.
        if (!email) {
          return;
        }
        const response = await fetch(`${BACKEND_URL}/api/validate-license`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ licenseKey: email })
        });

        if (response.ok) {
          const data = await response.json();
          if (pollGenerationRef.current !== pollGeneration) return;
          if (data.valid && data.tier === 'pro') {
            settlePaymentConfirmed(email, 'plugin_poll');
            return;
          }
        }
      } catch (_e) {
        // Network error, keep trying
      } finally {
        requestInFlight = false;
      }

      if (attempts >= maxAttempts) {
        if (!finishCurrentPoll()) return;
        setState(prev => ({
          ...prev,
          stage: 'setup',
          error: null,
          paymentCheckAvailable: true
        }));
        trackUiEvent('payment_poll_timeout', { attempts }, { dedupeByExport: true });
        askCheckoutFeedback('poll_timeout', confirmedPlan);
      }
    }, 3000);
    pollTimerRef.current = timerId;
  };

  const stopPaymentPolling = () => {
    pollGenerationRef.current += 1;
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const askCheckoutFeedback = (trigger: 'back_to_setup' | 'poll_timeout', plan: CheckoutPlan) => {
    // Ask once per checkout session, never after a confirmed payment.
    const pending = stateRef.current;
    const checkoutKey = pending.pendingCheckoutSessionId || pending.pendingCheckoutUrl || `${plan}:${trigger}`;
    if (checkoutFeedbackAskedRef.current === checkoutKey) return;
    checkoutFeedbackAskedRef.current = checkoutKey;
    setCheckoutFeedback({ plan, trigger });
    trackUiEvent('checkout_abandon_prompt_shown', { plan, trigger });
  };

  const handleCheckoutFeedback = (reason: CheckoutAbandonReason | 'dismissed') => {
    if (!checkoutFeedback) return;
    trackUiEvent('checkout_abandon_reason', {
      reason,
      plan: checkoutFeedback.plan,
      trigger: checkoutFeedback.trigger,
    });
    setCheckoutFeedback(null);
  };

  const handleCancelPaymentCheck = () => {
    stopPaymentPolling();
    const pendingPlan = stateRef.current.pendingCheckoutPlan;
    const plan: CheckoutPlan = pendingPlan === 'large_export' || pendingPlan === 'monthly'
      ? pendingPlan
      : upgradePlanRef.current;
    trackUiEvent('checkout_cancelled', { plan, source: 'back_to_setup' });
    askCheckoutFeedback('back_to_setup', plan);
    setState(prev => ({
      ...prev,
      stage: checkoutReturnStageRef.current === 'complete' ? 'complete' : 'setup',
      error: null,
      paymentCheckAvailable: !!(prev.userEmail || prev.pendingCheckoutSessionId),
      checkoutState: 'cancelled',
      notice: 'Checkout was not confirmed. Your flow and settings are unchanged.'
    }));
  };

  return { checkoutFeedback, startPaymentPolling, handleCancelPaymentCheck, handleCheckoutFeedback };
}
