import { NextRequest, NextResponse } from 'next/server';
import { recordEvent } from '@/lib/events';
import { getShare } from '@/lib/shareStorage';
import { referralMetadata } from '@/lib/referralAttribution';
import { isAutomatedWebRequest } from '@/lib/botTraffic';

const FIGMA_COMMUNITY_URL = 'https://www.figma.com/community/plugin/1606994616321079154';
const ALLOWED_SOURCES = new Set([
  'marketing_landing', 'review_room', 'review_room_footer', 'first_export_guide',
  'guide_client_delivery', 'guide_saas_walkthrough', 'guide_portfolio_case_study',
  'guide_client_delivery_example', 'guide_saas_walkthrough_example', 'guide_portfolio_case_study_example',
  'footer', 'changelog_intro', 'changelog_cta', 'compare_screen_recording',
  'compare_screen_recording_cta',
]);

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const requestedSource = request.nextUrl.searchParams.get('source') || '';
  const source = ALLOWED_SOURCES.has(requestedSource)
    || /^compare_[a-z0-9_]+(?:_cta)?$/.test(requestedSource)
    ? requestedSource.slice(0, 100)
    : 'unknown';
  const shareId = (request.nextUrl.searchParams.get('shareId') || '').slice(0, 32);
  const webActorId = (request.nextUrl.searchParams.get('web_actor_id') || '').slice(0, 128);
  const attribution = Object.fromEntries(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].flatMap((key) => {
    const value = request.nextUrl.searchParams.get(key)?.trim().slice(0, 100);
    const firstValue = request.nextUrl.searchParams.get(`first_${key}`)?.trim().slice(0, 100);
    return [
      ...(value ? [[key, value]] : []),
      ...(firstValue ? [[`first_${key}`, firstValue]] : []),
    ];
  }));

  // Crawlers and link checkers still get the redirect, but are not counted:
  // in Dec 2026 the footer link was "clicked" by 69 of 144 web actors.
  if (isAutomatedWebRequest(request.headers)) {
    return NextResponse.redirect(FIGMA_COMMUNITY_URL, 302);
  }

  try {
    const share = shareId ? await getShare(shareId) : null;
    await recordEvent(null, 'viral_growth_action', {
      ...referralMetadata(source, share),
      ...(webActorId ? { anonymousId: webActorId } : {}),
      ...attribution,
    });
  } catch (error) {
    // Acquisition must still work if analytics or share storage is degraded.
    console.warn('Figma referral analytics failed:', error);
  }

  return NextResponse.redirect(FIGMA_COMMUNITY_URL, 302);
}
