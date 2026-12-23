// The single source of credentials for backend scripts is the production
// environment in Vercel, pulled into backend/.env.production.local:
//
//   cd backend && npx vercel env pull .env.production.local --environment=production
//
// Re-run that after changing or rotating any variable in Vercel. Hand-edited
// copies drifted before (two said the free limit was 3 while production used 1).
// ENV_FILE=<path> overrides the file; variables already set in the shell win.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ENV_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env.production.local');

export function loadEnv(file = process.env.ENV_FILE || DEFAULT_ENV_FILE) {
  if (!fs.existsSync(file)) {
    throw new Error(`${file} is missing. From backend/, run: npx vercel env pull .env.production.local --environment=production`);
  }
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z_0-9]+)=(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '').replace(/\\n/g, '\n').trim();
  }
}
