import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// The repository is public. In 2026 a live Neon connection string, Stripe
// secrets and customers' email addresses were committed and stayed readable in
// history. Credentials belong in Vercel environment variables; customer
// addresses belong in script arguments or env vars, never in source.
const repoRoot = path.resolve(import.meta.dirname, '../..');

const CREDENTIAL_PATTERNS: Array<[string, RegExp]> = [
  // Only exact placeholders are exempt; a real password such as password123 is not.
  ['Postgres URL with a password', /postgres(?:ql)?:\/\/[^:\s/]+:(?!\*+@|<[^>@]*>@|\$\{[^}@]*\}@|password@|\.\.\.@)[^@\s]{6,}@/i],
  ['Neon password', /\bnpg_[A-Za-z0-9]{10,}/],
  ['Stripe secret or restricted key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/],
  ['Stripe webhook secret', /\bwhsec_[A-Za-z0-9]{20,}/],
  ['Resend API key', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Reserved example domains, plus specific product and placeholder addresses.
const ALLOWED_EMAIL_DOMAIN = /@(?:example\.(?:com|org|net)|your-domain\.com)$/i;
const ALLOWED_EMAILS = new Set(['support@protovid.app', 'anonymous@protovid.local', 'you@company.com', 'client@company.com']);

function trackedTextFiles(): Array<{ file: string; lines: string[] }> {
  return execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n')
    .filter(file => file && !/\.(png|jpg|jpeg|gif|mp4|webm|zip|ico|woff2?)$/i.test(file))
    .filter(file => fs.existsSync(path.join(repoRoot, file)))
    .map(file => ({ file, lines: fs.readFileSync(path.join(repoRoot, file), 'utf8').split('\n') }));
}

test('no tracked file contains a live credential', () => {
  const findings: string[] = [];
  for (const { file, lines } of trackedTextFiles()) {
    lines.forEach((line, index) => {
      for (const [label, pattern] of CREDENTIAL_PATTERNS) {
        if (pattern.test(line)) findings.push(`${file}:${index + 1} ${label}`);
      }
    });
  }
  assert.deepEqual(findings, []);
});

test('no tracked file contains a real person\'s email address', () => {
  const findings: string[] = [];
  // Lockfiles list third-party package maintainers' public contacts.
  for (const { file, lines } of trackedTextFiles().filter(({ file }) => !file.endsWith('package-lock.json'))) {
    lines.forEach((line, index) => {
      for (const [address] of line.matchAll(EMAIL)) {
        // Report the domain only, so a failing run does not repeat the address.
        if (!ALLOWED_EMAIL_DOMAIN.test(address) && !ALLOWED_EMAILS.has(address.toLowerCase())) findings.push(`${file}:${index + 1} …@${address.split('@')[1]}`);
      }
    });
  }
  assert.deepEqual(findings, []);
});
