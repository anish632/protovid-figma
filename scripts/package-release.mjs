// Builds the plugin and packages it for Figma Community upload:
//   npm run package -- <slug> [release-notes.md]
// Writes releases/protovid-plugin-v<version>-<slug>/ and a matching .zip.
// releases/ is gitignored: packages are uploaded, never committed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [slug, notesPath] = process.argv.slice(2);
if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
  console.error('Usage: npm run package -- <slug> [release-notes.md]   (slug: lowercase words joined by hyphens)');
  process.exit(1);
}

const version = fs.readFileSync(path.join(root, 'src/version.ts'), 'utf8').match(/PLUGIN_VERSION = '([^']+)'/)?.[1];
const packageVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
if (!version || version !== packageVersion) {
  console.error(`Version mismatch: src/version.ts has ${version}, package.json has ${packageVersion}.`);
  process.exit(1);
}

execFileSync(process.execPath, [path.join(root, 'build.js')], { cwd: root, stdio: 'inherit' });

const name = `protovid-plugin-v${version}-${slug}`;
const releasesDir = path.join(root, 'releases');
const target = path.join(releasesDir, name);
fs.rmSync(target, { recursive: true, force: true });
fs.rmSync(`${target}.zip`, { force: true });
fs.mkdirSync(path.join(target, 'dist'), { recursive: true });

for (const file of fs.readdirSync(path.join(root, 'dist'))) {
  if (/\.(js|html)$/.test(file)) fs.copyFileSync(path.join(root, 'dist', file), path.join(target, 'dist', file));
}
fs.copyFileSync(path.join(root, 'manifest.json'), path.join(target, 'manifest.json'));
if (notesPath) {
  fs.copyFileSync(path.resolve(notesPath), path.join(target, 'RELEASE-NOTES.md'));
} else {
  fs.writeFileSync(path.join(target, 'RELEASE-NOTES.md'), `# ProtoVid v${version}\n\nTODO: release notes for Figma Community.\n`);
}

execFileSync('zip', ['-qr', `${name}.zip`, name], { cwd: releasesDir, stdio: 'inherit' });
console.log(`Packaged ${path.relative(root, target)}.zip${notesPath ? '' : ' (release notes are a placeholder)'}`);
