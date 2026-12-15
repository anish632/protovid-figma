import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// The repository is public. In 2026 a live Neon connection string and Stripe
// secrets were committed in docs and stayed readable in history. Credentials
// belong in Vercel environment variables only.
const repoRoot = path.resolve(import.meta.dirname, '../..');

const CREDENTIAL_PATTERNS: Array<[string, RegExp]> = [
  ['Postgres URL with a password', /postgres(?:ql)?:\/\/[^:\s/]+:(?!\*|<|\$\{|password|pass@)[^@\s]{6,}@/i],
  ['Neon password', /\bnpg_[A-Za-z0-9]{10,}/],
  ['Stripe secret or restricted key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/],
  ['Stripe webhook secret', /\bwhsec_[A-Za-z0-9]{20,}/],
  ['Resend API key', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
];

test('no tracked file contains a live credential', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n')
    .filter(file => file && !/(^|\/)package-lock\.json$|\.(png|jpg|jpeg|gif|mp4|webm|zip|ico|woff2?)$/i.test(file));
  const findings: string[] = [];
  for (const file of files) {
    const fullPath = path.join(repoRoot, file);
    if (!fs.existsSync(fullPath)) continue;
    const lines = fs.readFileSync(fullPath, 'utf8').split('\n');
    lines.forEach((line, index) => {
      for (const [label, pattern] of CREDENTIAL_PATTERNS) {
        if (pattern.test(line)) findings.push(`${file}:${index + 1} ${label}`);
      }
    });
  }
  assert.deepEqual(findings, []);
});
