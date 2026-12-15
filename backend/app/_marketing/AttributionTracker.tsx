'use client';

import { useEffect } from 'react';

const ACTOR_KEY = 'protovid_web_actor_id';
const ATTRIBUTION_KEY = 'protovid_web_attribution_v1';
const IDENTITY_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'] as const;
type Attribution = Partial<Record<(typeof UTM_KEYS)[number], string>>;

function getActorId() {
  try {
    const saved = localStorage.getItem(ACTOR_KEY);
    if (saved) {
      let current = saved;
      let expiresAt = 0;
      try {
        const parsed = JSON.parse(saved) as { id?: string; expiresAt?: number };
        if (parsed.id) {
          current = parsed.id;
          expiresAt = Number(parsed.expiresAt) || 0;
        }
      } catch { /* Migrate the previous plain-string actor ID. */ }
      if (!expiresAt || expiresAt > Date.now()) {
        localStorage.setItem(ACTOR_KEY, JSON.stringify({ id: current, expiresAt: Date.now() + IDENTITY_TTL_MS }));
        return current;
      }
    }
    const linked = new URL(window.location.href).searchParams.get('web_actor_id');
    if (linked && /^[A-Za-z0-9_-]{1,128}$/.test(linked)) {
      localStorage.setItem(ACTOR_KEY, JSON.stringify({ id: linked, expiresAt: Date.now() + IDENTITY_TTL_MS }));
      return linked;
    }
    const created = `web_${crypto.randomUUID()}`;
    localStorage.setItem(ACTOR_KEY, JSON.stringify({ id: created, expiresAt: Date.now() + IDENTITY_TTL_MS }));
    return created;
  } catch {
    return `web_session_${Math.random().toString(36).slice(2)}`;
  }
}

export default function AttributionTracker() {
  useEffect(() => {
    const actor = getActorId();
    const url = new URL(window.location.href);
    const current: Attribution = {};
    UTM_KEYS.forEach((key) => {
      const value = url.searchParams.get(key)?.trim().slice(0, 100);
      if (value) current[key] = value;
    });

    let stored: { first?: Attribution; last?: Attribution; updatedAt?: number } = {};
    try { stored = JSON.parse(localStorage.getItem(ATTRIBUTION_KEY) || '{}'); } catch { /* Ignore malformed optional attribution. */ }
    const fresh = !stored.updatedAt || Date.now() - stored.updatedAt <= IDENTITY_TTL_MS;
    const first = fresh && stored.first && Object.keys(stored.first).length ? stored.first : current;
    const last = Object.keys(current).length ? current : fresh ? stored.last || {} : {};
    const updatedAt = Object.keys(current).length ? Date.now() : fresh ? stored.updatedAt : Date.now();
    try { localStorage.setItem(ATTRIBUTION_KEY, JSON.stringify({ first, last, updatedAt })); } catch { /* Attribution is optional. */ }

    // Review-link IDs are bearer tokens for private videos; never store them.
    const page = (url.pathname.startsWith('/share/') ? '/share/:id' : url.pathname).slice(0, 160);
    const eventId = `web_page_view:${actor}:${page}:${Date.now()}`;
    const pageType = url.pathname.startsWith('/guides/examples/') ? 'example_guide' : 'website';
    void fetch('/api/track', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ eventType: 'web_page_viewed', metadata: {
        anonymousId: actor, page, page_type: pageType, event_id: eventId,
        ...Object.fromEntries(Object.entries(first).map(([key, value]) => [`first_${key}`, value])),
        ...Object.fromEntries(Object.entries(last).map(([key, value]) => [`last_${key}`, value])),
      } }),
    }).catch(() => undefined);

    document.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((anchor) => {
      const href = new URL(anchor.href, window.location.origin);
      if (href.origin !== window.location.origin) return;
      if (!href.pathname.startsWith('/api/referrals/figma') && href.pathname !== '/pricing') return;
      href.searchParams.set('web_actor_id', actor);
      Object.entries(last).forEach(([key, value]) => { if (value) href.searchParams.set(key, value); });
      Object.entries(first).forEach(([key, value]) => { if (value) href.searchParams.set(`first_${key}`, value); });
      anchor.href = href.toString();
    });

    const onCtaClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>('a[data-growth-cta]');
      if (!anchor) return;
      const destination = new URL(anchor.href, window.location.origin);
      void fetch('/api/track', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ eventType: 'guide_example_cta_clicked', metadata: {
          anonymousId: actor, page,
          cta_id: anchor.dataset.growthCta?.slice(0, 80) || 'unknown',
          destination: destination.pathname.slice(0, 160),
          event_id: `guide_cta:${actor}:${crypto.randomUUID()}`,
          ...Object.fromEntries(Object.entries(first).map(([key, value]) => [`first_${key}`, value])),
          ...Object.fromEntries(Object.entries(last).map(([key, value]) => [`last_${key}`, value])),
        } }),
      }).catch(() => undefined);
    };
    document.addEventListener('click', onCtaClick, true);
    return () => document.removeEventListener('click', onCtaClick, true);
  }, []);

  return null;
}
