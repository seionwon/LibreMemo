// Runs the real-Chrome checks: `npm run test:browser`, with any further arguments passed on to
// `node --test` (for example `npm run test:browser -- --test-name-pattern=TTS`).
//
// The test files run side by side; every test still launches its own Chrome with its own
// profile. How many files run at once follows the machine: half its cores, eight at most.
// LIBREMEMO_BROWSER_TEST_CONCURRENCY sets it by hand (1: one file at a time, as before 2026-12-11).
//
// LIBREMEMO_LISTENING_FRAME=1 runs every check with the reading view that Safari gets (public/src/listening-frame.js,
// `deafFrames` in tests/chrome.mjs). Worth doing after a change to how a document is opened, shown or pressed.
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, prepareAssets } from './assets.mjs';

// The longest file, tests/browser.integration.mjs, is not listed: its tests run as the four
// browser-app-N files, a quarter each (see shardOf in tests/chrome.mjs).
export const BROWSER_TEST_FILES = [
  'browser-annotation-jump', 'browser-annotation-picking', 'browser-annotation-review',
  'browser-app-1', 'browser-app-2', 'browser-app-3', 'browser-app-4',
  'browser-branding', 'browser-device-sync', 'browser-export', 'browser-format-parity', 'browser-harness', 'browser-help',
  'browser-images-subtitles', 'browser-library-folders', 'browser-links', 'browser-listening-frame', 'browser-mobile', 'browser-office',
  'browser-pdf', 'browser-scroll-boxes', 'browser-security', 'browser-tts', 'browser-updates', 'browser-youtube-notes',
].map(name => `tests/${name}.integration.mjs`);

export function browserTestConcurrency(cores = availableParallelism(), asked = process.env.LIBREMEMO_BROWSER_TEST_CONCURRENCY) {
  const wanted = Number(asked);
  if (Number.isInteger(wanted) && wanted > 0) return wanted;
  return Math.max(1, Math.min(8, Math.floor(cores / 2)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await mkdir(join(root, 'test-results'), { recursive: true });
  // Every test prepares the generated files again. Done once here, the files it finds are already
  // right, and no test writes them while another one's page is being served.
  await prepareAssets();
  const child = spawn(process.execPath, [
    '--test', `--test-concurrency=${browserTestConcurrency()}`,
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=junit', '--test-reporter-destination=test-results/browser-results.xml',
    ...process.argv.slice(2), ...BROWSER_TEST_FILES,
  ], { cwd: root, stdio: 'inherit' });
  child.on('error', error => { console.error(error); process.exit(1); });
  child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 1));
}
