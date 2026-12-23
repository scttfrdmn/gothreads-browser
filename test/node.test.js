// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// threads012 under the Node supervisor: its stdout is stock Go's byte for byte, and its rendezvous line, which only
// several agents executing at once can print, is in that stdout. The host's own count is an upper bound (agent.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const guest = `${root}/testdata/threads012/threads012.wasm`;
const want = readFileSync(`${root}/testdata/threads012/expected.stdout`, 'utf8');

test('threads012 gives stock Go stdout under the Node supervisor, its rendezvous met', () => {
  for (let i = 0; i < 3; i++) {
    const r = spawnSync(process.execPath, [`${root}/src/node/host.js`, guest], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, `run ${i}: exit ${r.status} ${r.signal ?? ''}, stderr ${r.stderr}`);
    assert.equal(r.stdout, want, `run ${i}: stdout differs from stock Go's`);
    const m = /gothreads: (\d+) agent\(s\) started; at most (\d+) in guest code at once/.exec(r.stderr);
    assert.ok(m, `run ${i}: no host line in stderr ${r.stderr}`);
    assert.ok(Number(m[1]) >= 4, `run ${i}: ${m[1]} agents started, want at least 4`);
  }
});
