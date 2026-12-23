// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// threads012 in headless Chrome, through scripts/chrome.js: its stdout is stock Go's byte for byte. Without a Chrome
// binary (CHROME, or macOS's installed Google Chrome) the test fails rather than skipping, since a skip is no verdict.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const want = readFileSync(`${root}/testdata/threads012/expected.stdout`, 'utf8');

test('threads012 gives stock Go stdout in headless Chrome, its rendezvous met', () => {
  assert.ok(existsSync(chrome), `no Chrome at ${chrome}; set CHROME`);
  const r = spawnSync(process.execPath, [`${root}/scripts/chrome.js`, 'testdata/threads012/threads012.wasm'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''}, stderr ${r.stderr}`);
  assert.equal(r.stdout, want, 'stdout differs from stock Go\'s');
  assert.match(r.stderr, /gothreads: \d+ agent\(s\) started; at most \d+ in guest code at once \(Google Chrome/);
});
