#!/usr/bin/env node
// Screenshots of the demo for the landing page. Rerun after a visible change to the
// viewer, so the landing page shows the app as it is:
//
//   node scripts/landing-shots.mjs        (from app/; needs `cf auth login`)
//
// It builds the site, serves it with `vite preview --mode site`, captures each state below
// in a fresh browser at 2x as JPEG, and uploads them to the R2 bucket behind
// assets.detangled.dev under names carrying a hash of their content, so a cached copy is
// never stale. The images stay out of the repo: it keeps only src/landing/shots.json, the
// URL of each, which vite.config.ts writes into the landing page.
import { spawn, execSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = mkdtempSync(join(tmpdir(), 'landing-shots-'));
const BUCKET = 'detangled-site-assets';
const ASSETS = 'https://assets.detangled.dev';
const PORT = 5319;
const ORIGIN = `http://localhost:${PORT}`;

/** name → where to go, and how many steps to zoom out once there. */
const SHOTS = [
  // A change, with what it uses and what uses it, and its edges on the map.
  { name: 'node', path: '/map#g/pr-trpc-trpc-8236/n6_retrylink', zoomOut: 1 },
  // A whole pull request: its summary beside its place on the map.
  { name: 'pr', path: '/map#g/pr-honojs-hono-5693', zoomIn: 3 },
  // Every pull request on one map.
  { name: 'map', path: '/map' },
];

execSync('npx vite build --mode site', { cwd: app, stdio: 'inherit' });
const server = spawn('npx', ['vite', 'preview', '--mode', 'site', '--port', String(PORT), '--strictPort'], { cwd: app, stdio: 'ignore' });
try {
  for (let i = 0; ; i++) {
    try { await fetch(ORIGIN); break; } catch { if (i > 120) throw new Error('preview did not start'); }
    await new Promise((r) => setTimeout(r, 500));
  }
  const browser = await chromium.launch();
  for (const s of SHOTS) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await page.goto(ORIGIN + s.path);
    await page.waitForTimeout(3500);
    for (const [n, name] of [[s.zoomIn ?? 0, /zoom in/i], [s.zoomOut ?? 0, /zoom out/i]]) {
      for (let i = 0; i < n; i++) {
        await page.getByRole('button', { name }).first().click();
        await page.waitForTimeout(800);
      }
    }
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(out, `${s.name}.jpg`), type: 'jpeg', quality: 72 });
    await page.close();
    process.stderr.write(`landing-shots: ${s.name}.jpg\n`);
  }
  await browser.close();
} finally {
  server.kill();
}

const manifest = {};
for (const s of SHOTS) {
  const file = join(out, `${s.name}.jpg`);
  const key = `landing/${s.name}-${createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10)}.jpg`;
  execFileSync('npx', ['cf', 'r2', 'objects', 'put', key, '--bucket-name', BUCKET, '--file', file, '--content-type', 'image/jpeg'], { cwd: app, stdio: ['ignore', 'ignore', 'inherit'] });
  manifest[s.name] = `${ASSETS}/${key}`;
  process.stderr.write(`landing-shots: uploaded ${key}\n`);
}
writeFileSync(join(app, 'src/landing/shots.json'), JSON.stringify(manifest, null, 2) + '\n');
