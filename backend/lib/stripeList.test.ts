import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listAllStripe } from './stripeList';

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

test('no route or library asks autoPagingToArray for more than Stripe allows', () => {
  const root = path.resolve(__dirname, '..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) {
        for (const match of fs.readFileSync(full, 'utf8').matchAll(/autoPagingToArray\(\{\s*limit:\s*([\d_]+)/g)) {
          if (Number(match[1].replace(/_/g, '')) > 10_000) offenders.push(`${path.relative(root, full)}: ${match[1]}`);
        }
      }
    }
  };
  for (const dir of ['app', 'lib', 'scripts']) walk(path.join(root, dir));
  assert.deepEqual(offenders, []);
});
