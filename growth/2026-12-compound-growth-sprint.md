# Compound growth sprint — December 2026

Status: local work prepared; no public listing or post has been changed.

## Decision

For the next learning cycle, fix checkout confidence and measure the paid return path. Use the Figma Community listing as the single distribution channel to prepare and evaluate. Do not expand to more channels until current listing copy is aligned and the checkout funnel has a fresh, interpretable baseline.

Why: the Dec 18 UTC snapshot shows checkout creation without matching confirmed paid sessions. In the matured ordered cohort, 12 of 14 upgrade actors created checkout and one was confirmed paid. The measurement window is small, and sources do not reconcile perfectly, so diagnose session outcomes before changing prices or increasing traffic.

## Fresh baseline

Retrieved 2026-12-18 04:39 UTC using `backend/scripts/growth-snapshot.mjs`. Data is aggregate. Stripe results cover the configured account and are not product-filtered.

| Measure | Current evidence | Readout |
| --- | --- | --- |
| Plugin session actors, trailing 30 days | 244 | Actors, not unique people or installs |
| Export starters / successful exporters | 141 / 132 | 93.6% actor ratio; aggregate, not a strict ordered funnel |
| First exporters returning 1–7 days later | 0 / 153 matured | Repeat use is not yet a demonstrated loop; product may be naturally episodic |
| Upgrade actors → checkout creators → paid confirmation | 14 → 12 → 1, matured ordered cohort | Checkout creation is healthy relative to clicks; paid completion or confirmation needs diagnosis |
| Checkout / payment events, trailing 30 days | 11 checkout-created actors, 0 checkout-completed actors, 0 payment-confirmed actors in the stats aggregate | Event aggregate and cohort SQL differ; use Stripe session IDs to reconcile |
| Stripe checkout sessions paid, trailing 30 days | 0 | Configured account, not product-filtered; do not assume the plugin events map one-to-one |
| Stripe charges collected, trailing 30 days | 2 charges, $10 gross | Account-wide charges; cannot attribute to ProtoVid from this report |
| Share-link requests / copied links / review-room opens | 0 / 0 / 0 | No current evidence that review sharing is a growth loop |
| Connect-unlinked-frames requests, trailing 30 days | 0 | Adoption is not established; source event may be missing or the feature may be unused |

The previous September scorecard is stale for current decisions. The full aggregate snapshot is kept locally under `analysis/2026-12-17-usage` (gitignored, so not in the repository); its collection timestamp is Dec 18 UTC because retrieval occurred after midnight New York time.

## Product change made

The Stripe return page previously said “Your ProtoVid access is active” before checking the Stripe session. It now shows checkout status, distinguishes paid, pending, and verification-error responses, and lets the customer retry verification. This directly addresses trust and recovery at the point where the current funnel is weakest.

Success measure: for each created Stripe session, reconcile final Stripe status with the webhook/confirmation record. Report paid, unpaid/expired, still-open, and verification-error counts by session ID. Track support contacts about missing access. Do not interpret a page view as a paid conversion.

## Distribution channel: Figma Community listing

The listing draft now explains both existing connected flows and the one-click, row-by-row connection for unlinked top-level frames. It names the current export formats, resolutions, plan prices, and review-room retention windows. Before publication, compare all of those claims with the current listing and deployed product.

For the first 30 days after an authorized listing update, record weekly listing impressions and installs from Figma's own reporting, if available, plus first-export actors and checkout sessions from ProtoVid analytics. The Figma install boundary is not joinable to the website or plugin actor, so report those as parallel counts; do not claim listing installs caused the observed exports. If native listing metrics are unavailable, mark them unavailable instead of substituting redirect clicks.

## Learning agenda and gates

1. **Reconcile checkout outcomes.** Match each `checkout_created` Stripe session ID to final Stripe status and confirmation events. Inspect the 12 recent created sessions as a batch. If customers paid but ProtoVid did not record confirmation, fix event or entitlement recovery. If most sessions expired or remain unpaid, inspect checkout completion friction before changing the offer.
2. **Validate the return page.** Confirm the success page never claims access before payment is verified. Compare Stripe-paid sessions with confirmation success and payment-status checks. Keep the retry action visible for pending/error states.
3. **Run one listing cycle.** Update only the Figma Community listing after manual review. Capture its native impressions/installs, if offered, and compare with first exports and paid sessions as separate metrics.
4. **Revisit repeat value after checkout diagnosis.** Zero returns in 153 matured first-export actors suggests no measured repeat loop yet. Ask whether customers have recurring walkthrough jobs before adding retention features. A one-off client-delivery product can grow through referrals even with low creator retention; measure recipient referrals separately if instrumentation permits.

Do not price-test on this sample. Require at least 30 matured checkout sessions before drawing a conversion conclusion, and keep the customer-level result descriptive until volume supports a comparison. Keep the free first-export path intact.

## Update, December 22: plugin 1.3.31 prepared

**A cause worth fixing before judging price.** Since 1.3.27 checkout opens without an email, but the plugin discarded any saved checkout that had none. A buyer who closed the plugin, or took longer than 60 seconds to pay, was not unlocked automatically and had to find "Restore purchase". This does not explain the unpaid Stripe sessions: Stripe recorded no Pass payments in the snapshot. It does mean some earlier buyers may have paid without getting access. Compare paid Stripe sessions since November 2 with later exports from the same buyers.

| Problem in the data | Change | Watch |
| --- | --- | --- |
| Paid access could be lost | Confirm the saved Stripe session on reopen, on return to the plugin, and for 10 minutes after opening checkout | `payment_confirmed` with `source: session_recovery` |
| 0 Stripe-paid sessions in 30 days; 12 actors created checkout in the matured cohort (plugin events) | Stripe page states one-time terms; no promo-code box on Project Pass; reopen button | Stripe-paid sessions / Stripe sessions created, after 30 sessions |
| About a third of people who see setup never export | Default route shows the most screens; HD choice offers the free export | Export starters / setup viewers (baseline 141 / 209) |
| 0 uses of connect-frames | Clear label, works on selected frames, row-by-row order | `setup_frames_autoconnected` actors |
| 0 upgrade clicks from the post-export card in the audit's 30 days | Video preview, then "Get this video without the watermark" | `upgrade_clicked` after export |
| 0 of 153 first exporters returned within a week | Re-export button inside the Figma file | `plugin_opened` with `launch_source: relaunch_button` |

These changes ship together, so read each row against its own metric and do not attribute an overall lift to one of them. Release order: backend, then plugin, then listing.
