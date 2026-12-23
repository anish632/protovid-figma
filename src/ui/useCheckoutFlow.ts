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

// Paying takes most people longer than a minute: finding a card, a bank app
// prompt. Check often at first, then ease off.
const POLL_INTERVAL_MS = 3000;
const FAST_POLL_ATTEMPTS = 20;
const SLOW_POLL_EVERY = 3;
const POLL_WINDOW_MS = 10 * 60 * 1000;
// Every click back into the plugin fires a focus event.
const RECOVERY_THROTTLE_MS = 5000;
// A stalled request must not hold the poll open past its window.
const REQUEST_TIMEOUT_MS = 15 * 1000;

async function postJson(path: string, body: unknown): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // Read the body inside the timeout too: it can stall after the headers.
    const text = await response.text();
    return new Response(text || null, { status: response.status });
  } finally {
    clearTimeout(timer);
  }
}

const CHECKOUT_ENDED_NOTICE = 'That checkout no longer gives access. If you paid with another email, use Restore purchase.';

type SessionCheck =
  | { status: 'paid'; email: string }
  | { status: 'pending' }
  /** Checking again cannot help: the access has ended or the session is unusable. */
  | { status: 'ended' };

async function checkSession(sessionId: string): Promise<SessionCheck> {
  const response = await postJson('/api/billing/confirm-session', { sessionId });
  if (response.status === 410 || response.status === 400) return { status: 'ended' };
  if (!response.ok) return { status: 'pending' };
  const data = await response.json();
  return data.confirmed && typeof data.email === 'string' && data.email
    ? { status: 'paid', email: data.email }
    : { status: 'pending' };
}

export function useCheckoutFlow({ setState, stateRef, trackUiEvent, upgradePlanRef, checkoutReturnStageRef }: CheckoutFlowDeps) {
  const pollTimerRef = useRef<number | null>(null);
  const pollGenerationRef = useRef(0);
  const checkoutFeedbackAskedRef = useRef<string | null>(null);
  const settledSessionRef = useRef<string | null>(null);
  const recoveryInFlightRef = useRef(false);
  const lastRecoveryAtRef = useRef(0);
  const [checkoutFeedback, setCheckoutFeedback] = useState<CheckoutFeedback | null>(null);

  // Stop polling on unmount
  useEffect(() => () => {
    pollGenerationRef.current += 1;
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
  }, []);

  const applyConfirmedPayment = (confirmedEmail: string, plan: CheckoutPlan, source: string, sessionId: string) => {
    if (sessionId && settledSessionRef.current === sessionId) return;
    settledSessionRef.current = sessionId || null;
    setCheckoutFeedback(null);
    trackUiEvent('payment_completed', { source, plan });
    trackUiEvent('payment_confirmed', { source, plan });
    setState(prev => {
      const busy = prev.stage === 'exporting' || prev.stage === 'scanning';
      return {
        ...prev,
        stage: busy ? prev.stage : 'setup',
        // They paid for HD, so don't leave the free resolution selected.
        settings: !busy && prev.settings.resolution === '720p'
          ? { ...prev.settings, resolution: '1080p' }
          : prev.settings,
        isPremium: true,
        userEmail: confirmedEmail || prev.userEmail,
        error: null,
        paymentCheckAvailable: false,
        pendingCheckoutUrl: '',
        pendingCheckoutEmail: '',
        pendingCheckoutPlan: '',
        pendingCheckoutSessionId: '',
        checkoutState: 'success',
        notice: getPaidAccessActivatedNotice(plan),
      };
    });
    // Notify plugin code so it persists the account email and entitlement.
    parent.postMessage({
      pluginMessage: {
        type: 'validate-license',
        data: {
          licenseKey: confirmedEmail,
          confirmed: true,
          // An email lookup proves the account is paid, not that this session was.
          sessionId: source === 'plugin_poll' ? '' : sessionId,
        },
      }
    }, '*');
  };

  // The saved checkout can no longer grant access, so stop offering to check it.
  const dropEndedCheckout = (sessionId: string, notice: string | null) => {
    settledSessionRef.current = sessionId;
    setState(prev => ({
      ...prev,
      stage: prev.stage === 'checking-payment' ? 'setup' : prev.stage,
      paymentCheckAvailable: false,
      pendingCheckoutUrl: '',
      pendingCheckoutEmail: '',
      pendingCheckoutPlan: '',
      pendingCheckoutSessionId: '',
      checkoutState: 'idle',
      notice: notice ?? prev.notice,
    }));
    parent.postMessage({ pluginMessage: { type: 'clear-pending-checkout', data: { sessionId } } }, '*');
  };

  // Quietly checks a checkout the buyer may have finished while the plugin was
  // closed or after polling stopped. Says nothing unless it was paid.
  const recoverPendingPayment = async (sessionId: string, plan: CheckoutPlan | '' = '') => {
    if (!sessionId || recoveryInFlightRef.current || settledSessionRef.current === sessionId) return;
    if (Date.now() - lastRecoveryAtRef.current < RECOVERY_THROTTLE_MS) return;
    lastRecoveryAtRef.current = Date.now();
    recoveryInFlightRef.current = true;
    try {
      const result = await checkSession(sessionId);
      // The account was switched while this was in flight.
      if (stateRef.current.pendingCheckoutSessionId !== sessionId) return;
      if (result.status === 'pending') return;
      stopPaymentPolling();
      if (result.status === 'ended') {
        dropEndedCheckout(sessionId, stateRef.current.stage === 'checking-payment' ? CHECKOUT_ENDED_NOTICE : null);
        return;
      }
      applyConfirmedPayment(result.email, plan === 'large_export' ? 'large_export' : 'monthly', 'session_recovery', sessionId);
    } catch (_error) {
      // Offline or a server hiccup: the next focus or launch tries again.
    } finally {
      recoveryInFlightRef.current = false;
    }
  };

  // Coming back from the browser is the moment a payment is most likely done.
  useEffect(() => {
    const onFocus = () => {
      const current = stateRef.current;
      if (current.isPremium || !current.pendingCheckoutSessionId) return;
      void recoverPendingPayment(current.pendingCheckoutSessionId, current.pendingCheckoutPlan);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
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

    const deadline = Date.now() + POLL_WINDOW_MS;
    let ticks = 0;
    let attempts = 0;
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
      applyConfirmedPayment(confirmedEmail, confirmedPlan, source, sessionId);
    };

    timerId = window.setInterval(async () => {
      if (pollGenerationRef.current !== pollGeneration) return;
      ticks++;
      if (requestInFlight) return;
      if (ticks > FAST_POLL_ATTEMPTS && Date.now() < deadline && ticks % SLOW_POLL_EVERY !== 0) return;

      requestInFlight = true;
      attempts++;

      try {
        // Prefer sessionId confirmation: it works even when we never collected an
        // email up front (Stripe captured it on the hosted checkout page).
        if (sessionId) {
          const result = await checkSession(sessionId);
          if (pollGenerationRef.current !== pollGeneration) return;
          if (result.status === 'paid') {
            settlePaymentConfirmed(result.email, 'session_confirm');
            return;
          }
          if (result.status === 'ended') {
            if (finishCurrentPoll()) dropEndedCheckout(sessionId, CHECKOUT_ENDED_NOTICE);
            return;
          }
        }

        // Email fallback: returning buyers, or checkouts resumed without a
        // sessionId, are still detected by validating the known account email.
        if (email) {
          const response = await postJson('/api/validate-license', { licenseKey: email });

          if (response.ok) {
            const data = await response.json();
            if (pollGenerationRef.current !== pollGeneration) return;
            if (data.valid && data.tier === 'pro') {
              settlePaymentConfirmed(email, 'plugin_poll');
              return;
            }
          }
        }
      } catch (_e) {
        // Network error, keep trying
      } finally {
        requestInFlight = false;
      }

      if (Date.now() >= deadline) {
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
    }, POLL_INTERVAL_MS);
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

  return { checkoutFeedback, startPaymentPolling, recoverPendingPayment, handleCancelPaymentCheck, handleCheckoutFeedback };
}
