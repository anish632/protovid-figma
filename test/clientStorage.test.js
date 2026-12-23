const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');

const HOUR = 60 * 60 * 1000;

function loadStorage() {
  const store = new Map();
  const figma = {
    clientStorage: {
      getAsync: async key => store.get(key),
      setAsync: async (key, value) => { store.set(key, value); },
      deleteAsync: async key => { store.delete(key); },
    },
  };
  const { outputFiles } = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '../src/sandbox/clientStorage.ts')],
    bundle: true, write: false, format: 'cjs', platform: 'node',
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'figma', outputFiles[0].text)(module, module.exports, figma);
  return { storage: module.exports, store };
}

function checkout(storage, overrides = {}) {
  return {
    email: '',
    url: 'https://checkout.example/session',
    plan: 'large_export',
    sessionId: 'cs_test_1',
    createdAt: new Date().toISOString(),
    checkoutConfigVersion: storage.CHECKOUT_SESSION_CONFIG_VERSION,
    ...overrides,
  };
}

test('a checkout opened without an email survives closing the plugin', async () => {
  const { storage } = loadStorage();
  await storage.savePendingCheckout(checkout(storage));
  const pending = await storage.loadPendingCheckout();
  assert.equal(pending.sessionId, 'cs_test_1');
  assert.equal(pending.url, 'https://checkout.example/session');
});

test('an expired link is dropped but its payment can still be confirmed for a week', async () => {
  const { storage, store } = loadStorage();
  await storage.savePendingCheckout(checkout(storage, { createdAt: new Date(Date.now() - 48 * HOUR).toISOString() }));
  const pending = await storage.loadPendingCheckout();
  assert.equal(pending.url, '');
  assert.equal(pending.sessionId, 'cs_test_1');

  await storage.savePendingCheckout(checkout(storage, { createdAt: new Date(Date.now() - 8 * 24 * HOUR).toISOString() }));
  assert.equal(await storage.loadPendingCheckout(), null);
  assert.equal(store.has('pendingCheckout'), false);
});

test('only a checkout with a different known email belongs to another account', () => {
  const { storage } = loadStorage();
  assert.equal(storage.isOtherAccountsCheckout(checkout(storage), 'a@example.com'), false);
  assert.equal(storage.isOtherAccountsCheckout(checkout(storage, { email: 'A@example.com ' }), 'a@example.com'), false);
  assert.equal(storage.isOtherAccountsCheckout(checkout(storage, { email: 'b@example.com' }), 'a@example.com'), true);
});

test('switching accounts abandons a checkout that was opened without an email', () => {
  const { storage } = loadStorage();
  assert.equal(storage.isOtherAccountsCheckout(checkout(storage), 'b@example.com', 'a@example.com'), true);
  assert.equal(storage.isOtherAccountsCheckout(checkout(storage), 'a@example.com', 'a@example.com'), false);
  // First email on this installation: the open checkout is still theirs.
  assert.equal(storage.isOtherAccountsCheckout(checkout(storage), 'b@example.com', ''), false);
});
