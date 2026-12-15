import fs from 'node:fs';
import { syncBillingRecovery } from '../lib/billingRecovery';
import { buildEntitlementResponse } from '../lib/entitlement';
for (const line of fs.readFileSync('.env.billing-recovery.local', 'utf8').split(/\r?\n/)) {
  const match = line.match(/^([A-Z_0-9]+)=(.*)$/);
  if (match) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '').replace(/\\n/g, '\n').trim();
}
// Usage: npx tsx scripts/sync-billing-recovery.ts <email> [email...]
async function main() {
  const emails = process.argv.slice(2);
  if (!emails.length) throw new Error('Pass the customer emails to reconcile as arguments.');
  for (const email of emails) {
    const subscription = await syncBillingRecovery(email);
    const entitlement = buildEntitlementResponse(email, subscription);
    console.log(JSON.stringify({ email, tier: subscription.tier, status: subscription.status, billingState: subscription.billingState,
      isPaid: entitlement.isPaid, billingNotice: entitlement.billingNotice }));
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
