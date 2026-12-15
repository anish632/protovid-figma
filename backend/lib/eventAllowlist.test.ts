import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { eventTypeSchema } from './validation.js';

// /api/track rejects any event name missing from eventTypeSchema, and the
// plugin swallows that failure. Six plugin events (including the v1.3.24
// auto-connect activation events) were silently dropped this way in 2026.
// Plugin calls are now type-checked against lib/analyticsEvents.ts; this scan
// also covers untyped senders such as website pages posting JSON bodies.
const backendRoot = path.resolve(import.meta.dirname, '..');
const SOURCE_ROOTS = [
  path.resolve(backendRoot, '../src'),
  path.join(backendRoot, 'app'),
];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|js)$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name) ? [full] : [];
  });
}

function emittedEventNames(): Map<string, string> {
  const names = new Map<string, string>();
  const patterns = [
    /\btrack(?:Ui)?Event\(\s*['"]([a-z0-9_]+)['"]/g,
    /\btrack(?:Ui)?Event\([^,'"()]*\?\s*['"]([a-z0-9_]+)['"]\s*:\s*['"]([a-z0-9_]+)['"]/g,
    /\beventType:\s*['"]([a-z0-9_]+)['"]/g,
  ];
  for (const file of SOURCE_ROOTS.flatMap(sourceFiles)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        for (const name of match.slice(1)) if (name) names.set(name, path.relative(backendRoot, file));
      }
    }
  }
  return names;
}

test('every event the plugin or website sends to /api/track is accepted', () => {
  const allowed = new Set<string>(eventTypeSchema.options);
  const emitted = emittedEventNames();
  assert.ok(emitted.size > 50, `expected to find the plugin's events, found ${emitted.size}`);
  const rejected = [...emitted].filter(([name]) => !allowed.has(name)).map(([name, file]) => `${name} (${file})`);
  assert.deepEqual(rejected, []);
});
