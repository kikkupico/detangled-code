#!/usr/bin/env node
// Builds the graph viewer (app/) and copies it into ./viewer, where the published package
// looks for it (src/serve.ts, viewerDir). Run by `npm pack` and `npm publish` through
// prepack, so the tarball carries the viewer that `detangled --open` and `detangled app`
// serve; in the repo the CLI uses app/dist directly. Run `npm run showcase` before a release
// that changes the analyser: the graphs shipped are the ones it last wrote.
import { execSync } from 'node:child_process';
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '../../../app');
const viewer = join(here, '../viewer');

execSync('npm ci', { cwd: app, stdio: 'inherit' });
execSync('npm run build', { cwd: app, stdio: 'inherit' });
if (!existsSync(join(app, 'dist/index.html'))) throw new Error('viewer build produced no index.html');
rmSync(viewer, { recursive: true, force: true });
cpSync(join(app, 'dist'), viewer, { recursive: true });

// The showcase's graphs too, so `detangled app` opens without fetching and analysing them.
const showcase = join(here, '../showcase');
rmSync(showcase, { recursive: true, force: true });
cpSync(join(app, 'src/demo/graphs'), showcase, { recursive: true });
process.stderr.write(`bundle-viewer: copied ${join(app, 'dist')} to ${viewer}\n`);
