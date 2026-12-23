// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// threads012 in headless Chrome, through scripts/chrome.js: its stdout is stock Go's byte for byte, with more than one
// agent executing guest code at once, and under --serial the same stdout with one. Without a Chrome binary (CHROME,
// or macOS's installed Google Chrome) the test fails rather than skipping, since a skip is no verdict.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const want = readFileSync(`${root}/testdata/threads012/expected.stdout`, 'utf8');
const line = /gothreads: \d+ agent\(s\) started; at most (\d+) executing guest code at once( \(serial\))? \(Google Chrome/;

const run = (flags) => {
  assert.ok(existsSync(chrome), `no Chrome at ${chrome}; set CHROME`);
  const r = spawnSync(process.execPath, [`${root}/scripts/chrome.js`, ...flags, 'testdata/threads012/threads012.wasm'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''}, stderr ${r.stderr}`);
  assert.equal(r.stdout, want, 'stdout differs from stock Go\'s');
  const m = line.exec(r.stderr);
  assert.ok(m, `no host line in stderr ${r.stderr}`);
  return { peak: Number(m[1]), serial: Boolean(m[2]) };
};

test('threads012 gives stock Go stdout in headless Chrome, with several agents executing at once', () => {
  const { peak, serial } = run([]);
  assert.ok(!serial);
  assert.ok(peak > 1, `at most ${peak} executing at once, want more than 1`);
});

test('under --serial threads012 gives the same stdout in headless Chrome with one agent executing at a time', () => {
  const { peak, serial } = run(['--serial']);
  assert.ok(serial);
  assert.equal(peak, 1, `at most ${peak} executing at once under --serial, want 1`);
});
