import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeShareHeaderValue } from './shareHeaderValue.js';

test('decodes UTF-8 values transported through ASCII-only headers', () => {
  assert.equal(decodeShareHeaderValue('utf8:01%20%E2%80%94%20Caf%C3%A9%20%F0%9F%8E%A8'), '01 — Café 🎨');
});

test('preserves legacy unencoded header values', () => {
  assert.equal(decodeShareHeaderValue('Prototype Main Flow'), 'Prototype Main Flow');
  assert.equal(decodeShareHeaderValue(null), null);
});

test('rejects malformed encoded values instead of storing the transport string', () => {
  assert.equal(decodeShareHeaderValue('utf8:%E0%A4%A'), null);
});

test('drops NUL characters that Postgres text columns reject', () => {
  assert.equal(decodeShareHeaderValue('utf8:%00Home%00'), 'Home');
});
