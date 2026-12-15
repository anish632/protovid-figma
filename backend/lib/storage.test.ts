import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeFreeExport } from './storage.js';

// Production schema of protovid_subscriptions (information_schema, Dec 2026).
const SUBSCRIPTION_COLUMNS = [
  'email', 'tier', 'status', 'stripe_customer_id', 'stripe_subscription_id',
  'current_period_end', 'exports_this_month', 'last_reset_month', 'created_at',
  'updated_at', 'first_export_date', 'billing_state',
];

async function captureQuotaStatement(): Promise<string> {
  let statement = '';
  await consumeFreeExport('pv_test_actor', 1, async (strings) => {
    statement = strings.join('$1');
    return [];
  });
  return statement;
}

function unqualifiedColumns(clause: string): string[] {
  const stripped = clause.replace(/\b(?:protovid_subscriptions|EXCLUDED)\.\w+/gi, '');
  return SUBSCRIPTION_COLUMNS.filter(column => new RegExp(`\\b${column}\\b`).test(stripped));
}

test('free-quota upsert qualifies every column in its conflict clause', async () => {
  // An unqualified column here is ambiguous with EXCLUDED, so Postgres rejects
  // the statement and no free export is ever counted. This ran in production
  // from September to December 2026.
  const statement = await captureQuotaStatement();
  const setStart = statement.indexOf('DO UPDATE SET');
  const whereStart = statement.indexOf('WHERE', setStart);
  const returningStart = statement.indexOf('RETURNING', whereStart);
  assert.ok(setStart > 0 && whereStart > setStart && returningStart > whereStart);

  // SET targets are bare by definition; only their right-hand sides are checked.
  const setValues = statement
    .slice(setStart + 'DO UPDATE SET'.length, whereStart)
    .replace(/(^|,)\s*\w+\s*=(?!=)/g, '$1');
  const where = statement.slice(whereStart + 'WHERE'.length, returningStart);

  assert.deepEqual(unqualifiedColumns(setValues), []);
  assert.deepEqual(unqualifiedColumns(where), []);
});

test('free-quota upsert reports an exhausted allowance as null', async () => {
  assert.equal(await consumeFreeExport('pv_test_actor', 1, async () => []), null);
});
