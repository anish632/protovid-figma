const assert = require('node:assert/strict');
const test = require('node:test');
const { encodeShareHeaderValue } = require('../src/shareHeaderValue.js');

test('encodes Unicode share metadata into an ASCII-safe HTTP header value', () => {
  const value = encodeShareHeaderValue('01 — Café 🎨');
  assert.match(value, /^[\x00-\x7F]+$/);
  assert.equal(value, 'utf8:01%20%E2%80%94%20Caf%C3%A9%20%F0%9F%8E%A8');
});

test('encodes percent signs and spaces without ambiguity', () => {
  assert.equal(encodeShareHeaderValue('100% ready'), 'utf8:100%25%20ready');
});
