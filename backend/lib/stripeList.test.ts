import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { forEachStripe, listAllStripe } from './stripeList';

function fakeList(count: number) {
  return {
    async autoPagingEach(onItem: (item: number) => unknown) {
      for (let i = 0; i < count; i++) await onItem(i);
    },
  };
}

test('collects every item, past the 10,000 that autoPagingToArray allows', async () => {
  const items = await listAllStripe(fakeList(25_000));
  assert.equal(items.length, 25_000);
  assert.equal(items[24_999], 24_999);
});

test('returns an empty list for an empty account', async () => {
  assert.deepEqual(await listAllStripe(fakeList(0)), []);
});

test('waits for async callbacks and passes on their errors', async () => {
  const seen: number[] = [];
  await forEachStripe(fakeList(3), async item => {
    await new Promise(resolve => setTimeout(resolve, 5));
    seen.push(item);
  });
  assert.deepEqual(seen, [0, 1, 2]);
  await assert.rejects(
    forEachStripe(fakeList(3), async item => { if (item === 1) throw new Error('boom'); }),
    /boom/,
  );
});

// Every autoPagingToArray call must pass a literal limit of at most 10,000.
// A constant, an expression or a missing limit can't be checked here, so it
// counts as a failure: use listAllStripe or forEachStripe instead.
function oversizedPagingCalls(source: string): string[] {
  const offenders: string[] = [];
  for (const match of source.matchAll(/autoPagingToArray\s*\(/g)) {
    const rest = source.slice(match.index! + match[0].length, match.index! + match[0].length + 80);
    const literal = rest.match(/^\s*\{\s*limit\s*:\s*([\d_]+)\s*,?\s*\}\s*\)/);
    const limit = literal ? Number(literal[1].replace(/_/g, '')) : NaN;
    if (!(limit <= 10_000)) offenders.push(rest.split('\n')[0].trim() || '(no limit)');
  }
  return offenders;
}

test('the paging check flags constants, expressions and missing limits', () => {
  assert.deepEqual(oversizedPagingCalls('list.autoPagingToArray({ limit: 10_000 })'), []);
  assert.deepEqual(oversizedPagingCalls('list.autoPagingToArray({ limit: 500, })'), []);
  assert.equal(oversizedPagingCalls('list.autoPagingToArray({ limit: 100_000 })').length, 1);
  assert.equal(oversizedPagingCalls('list.autoPagingToArray({ limit: MAX_ITEMS })').length, 1);
  assert.equal(oversizedPagingCalls('list.autoPagingToArray({ limit: 10_000 * 10 })').length, 1);
  assert.equal(oversizedPagingCalls('list.autoPagingToArray(options)').length, 1);
  assert.equal(oversizedPagingCalls('list.autoPagingToArray()').length, 1);
});

test('no route, library or script asks autoPagingToArray for more than Stripe allows', () => {
  const root = path.resolve(__dirname, '..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && !full.endsWith('stripeList.test.ts')) {
        for (const call of oversizedPagingCalls(fs.readFileSync(full, 'utf8'))) {
          offenders.push(`${path.relative(root, full)}: ${call}`);
        }
      }
    }
  };
  for (const dir of ['app', 'lib', 'scripts']) walk(path.join(root, dir));
  assert.deepEqual(offenders, []);
});
