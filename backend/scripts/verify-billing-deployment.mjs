import { loadEnv } from './loadEnv.mjs';
import assert from 'node:assert/strict';
loadEnv();
const env = process.env;
const origin = 'https://protovid.dasgroupllc.com';
const account = await fetch(`${origin}/account`);
assert.equal(account.status, 200);
const html = await account.text();
assert(html.includes('Resolve payments and manage your subscription.'));
assert(html.includes('https://billing.stripe.com/p/login/'));
console.log('Production account page and hosted portal link passed.');
// Customer fixtures are passed in, never committed (this repository is public):
//   node scripts/verify-billing-deployment.mjs <past-due-email> <canceled-email>
const [pastDueEmail, canceledEmail] = process.argv.slice(2);
if (!pastDueEmail || !canceledEmail) throw new Error('Pass a past-due and a canceled customer email as arguments.');
for (const [email, status, title] of [
  [pastDueEmail, 'past_due', 'Your renewal needs attention'],
  [canceledEmail, 'canceled', 'Your paid subscription has ended'],
]) {
  const response = await fetch(`${origin}/api/exports/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.subscriptionStatus, status);
  assert.equal(data.isPaid, false);
  assert.equal(data.billingNotice.title, title);
  console.log(`${status}: production entitlement and billing notice passed.`);
}
const unpaidCheckout = await fetch(`${origin}/api/billing/checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: pastDueEmail, plan: 'monthly' }) });
assert.equal(unpaidCheckout.status, 409);
assert.equal((await unpaidCheckout.json()).code, 'billing_recovery_required');
console.log('Past-due duplicate checkout blocked without creating a payment.');
const unauthorized = await fetch(`${origin}/api/maintenance/billing-recovery`);
assert.equal(unauthorized.status, 401);
const unsignedWebhook = await fetch(`${origin}/api/billing/webhook`, { method: 'POST', body: '{}' });
assert.equal(unsignedWebhook.status, 400);
console.log('Cron authentication and webhook signature enforcement passed.');
// Reconciliation can email customers, so it only runs where no sender is set up.
if (env.RESEND_API_KEY || env.BILLING_MANAGEMENT_EMAIL_FROM) {
  console.log('SKIPPED: production reconciliation, because an email sender is configured and it could email customers.');
} else {
  const cron = await fetch(`${origin}/api/maintenance/billing-recovery`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } });
  assert.equal(cron.status, 200);
  const result = await cron.json();
  assert(!result.results.sent);
  assert(!result.results.failed);
  console.log('Production reconciliation passed; no emails sent:', JSON.stringify(result));
}
