/**
 * Copies the PitchPlease engine (AudioWorklet, WASM kernels) and its model
 * weights into public/pitchplease/ so Vite serves them as plain static files.
 *
 * The detector resolves those URLs relative to `pitchplease.js`; once bundled
 * that file lives under /assets, so the assets must be self-hosted and passed
 * explicitly through `assetBaseUrl`. Run by `dev` and `build`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = path.join(
  root,
  'node_modules',
  '@markusstrasser',
  'pitchplease'
);
const destination = path.join(root, 'public', 'pitchplease');

if (!fs.existsSync(packageRoot)) {
  console.warn(
    '[pitchplease] module absent : lancez `bun install` puis relancez.'
  );
  process.exit(0);
}

// Copy in place: deleting the folder while a dev server is running leaves
// Vite serving stale/HTML responses for the worklet and WASM files.
fs.mkdirSync(destination, { recursive: true });

fs.cpSync(path.join(packageRoot, 'engine'), path.join(destination, 'engine'), {
  recursive: true,
});

// Only the two models the app can run: `piano` by default, `fast` after a CPU
// downgrade. Shipping `voice` would add 545 KB for nothing.
fs.mkdirSync(path.join(destination, 'models'), { recursive: true });
for (const model of ['piano.bin', 'fast.bin']) {
  fs.copyFileSync(
    path.join(packageRoot, 'models', model),
    path.join(destination, 'models', model)
  );
}

const count = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
    const full = path.join(dir, entry.name);
    return total + (entry.isDirectory() ? count(full) : 1);
  }, 0);

console.log(
  `[pitchplease] ${count(destination)} fichiers copiés dans public/pitchplease/`
);
