// Read-only aggregate report for the example-guide funnel; emits no identities.
// Run from backend: npm run analytics:guide-examples
import fs from 'node:fs';
import { neon } from '@neondatabase/serverless';

const envFile = process.env.GROWTH_ENV_FILE || '.env.production';
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z_0-9]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '').replace(/\\n/g, '\n').trim();
  }
}

if (!process.env.NEON_DATABASE_URL) throw new Error('NEON_DATABASE_URL is required');
const sql = neon(process.env.NEON_DATABASE_URL);
const [funnel, ctas] = await Promise.all([
  sql.query(fs.readFileSync('../growth/2026-09-organic/guide-funnel-30d.sql', 'utf8')),
  sql.query(fs.readFileSync('../growth/2026-09-organic/guide-cta-30d.sql', 'utf8')),
]);

console.log(JSON.stringify({
  asOf: new Date().toISOString(),
  window: 'trailing 30 days',
  attribution: 'Browser-local actor and first/last UTM; Figma Community install and activation remain unjoined.',
  guides: funnel,
  ctas,
}, null, 2));
