'use client';

import { useEffect, useState } from 'react';

type ConfirmationState = 'idle' | 'confirming' | 'confirmed' | 'pending' | 'ended' | 'unverifiable' | 'error';

export function SuccessConfirmation({ sessionId }: { sessionId?: string }) {
  const [state, setState] = useState<ConfirmationState>(sessionId ? 'confirming' : 'idle');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!sessionId) return;

    let canceled = false;

    async function confirmSession() {
      try {
        const response = await fetch('/api/billing/confirm-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        });

        if (!canceled) {
          if (response.ok) setState('confirmed');
          else if (response.status === 409) setState('pending');
          else if (response.status === 410) setState('ended');
          else if (response.status === 400) setState('unverifiable');
          else setState('error');
        }
      } catch (_error) {
        if (!canceled) setState('error');
      }
    }

    confirmSession();

    return () => {
      canceled = true;
    };
  }, [sessionId, attempt]);

  if (state === 'confirmed') {
    return (
      <div role="status" aria-live="polite">
        <p style={{ color: '#86efac', fontSize: 16, marginBottom: 16 }}>Payment confirmed. Return to Figma; ProtoVid will unlock paid access automatically.</p>
      </div>
    );
  }

  if (state === 'pending') {
    return (
      <div role="status" aria-live="polite">
        <p style={{ color: '#fcd34d', fontSize: 15, marginBottom: 12 }}>This checkout is not marked paid yet. If you just completed payment, wait a moment and check again. Otherwise, return to Figma and use Check payment status.</p>
        <button type="button" onClick={() => { setState('confirming'); setAttempt(value => value + 1); }} style={{ padding: '10px 16px', borderRadius: 6, border: '1px solid #66756b', background: '#17221b', color: '#fff', cursor: 'pointer' }}>Check again</button>
      </div>
    );
  }

  // Trying again cannot change either of these, so neither offers a retry.
  if (state === 'ended' || state === 'unverifiable') {
    return (
      <div role="status" aria-live="polite">
        <p style={{ color: '#fcd34d', fontSize: 15, marginBottom: 12 }}>
          {state === 'ended'
            ? 'This payment went through, but the access it bought has ended. Open ProtoVid in Figma to upgrade again.'
            : <>We could not match this link to a purchase. In Figma, use Restore purchase with your checkout email, or write to <a href="mailto:support@protovid.app" style={{ color: 'inherit' }}>support@protovid.app</a>.</>}
        </p>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div role="status" aria-live="polite">
        <p style={{ color: '#fcd34d', fontSize: 15, marginBottom: 12 }}>We could not verify this checkout right now. Return to Figma and use Check payment status, or try again here.</p>
        <button type="button" onClick={() => { setState('confirming'); setAttempt(value => value + 1); }} style={{ padding: '10px 16px', borderRadius: 6, border: '1px solid #66756b', background: '#17221b', color: '#fff', cursor: 'pointer' }}>Try again</button>
      </div>
    );
  }

  if (state === 'confirming') {
    return (
      <p role="status" aria-live="polite" style={{ color: '#cbd5e1', fontSize: 14, marginBottom: 16 }}>
        Confirming your paid access...
      </p>
    );
  }

  return <p style={{ color: '#cbd5e1', fontSize: 15 }}>Return to ProtoVid in Figma and use Check payment status to confirm access.</p>;
}
