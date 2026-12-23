// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// threads012 under the Node supervisor: its stdout is stock Go's byte for byte, and the host's count of agents
// executing guest code at once is above 1. Under --serial, the count's neuter, the stdout is the same and the count
// is 1, so the count reads the host's parallelism rather than the guest's output (src/agentcore.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const guest = `${root}/testdata/threads012/threads012.wasm`;
const want = readFileSync(`${root}/testdata/threads012/expected.stdout`, 'utf8');
const line = /gothreads: (\d+) agent\(s\) started; at most (\d+) executing guest code at once( \(serial\))?/;

const runs = (flags, check) => {
  for (let i = 0; i < 3; i++) {
    const r = spawnSync(process.execPath, [`${root}/src/node/host.js`, ...flags, guest], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, `run ${i}: exit ${r.status} ${r.signal ?? ''}, stderr ${r.stderr}`);
    assert.equal(r.stdout, want, `run ${i}: stdout differs from stock Go's`);
    const m = line.exec(r.stderr);
    assert.ok(m, `run ${i}: no host line in stderr ${r.stderr}`);
    assert.ok(Number(m[1]) >= 4, `run ${i}: ${m[1]} agents started, want at least 4`);
    check(i, Number(m[2]), Boolean(m[3]));
  }
};

test('threads012 gives stock Go stdout under the Node supervisor, with several agents executing at once', () => {
  runs([], (i, peak, serial) => {
    assert.ok(!serial, `run ${i}: the host line says serial`);
    assert.ok(peak > 1, `run ${i}: at most ${peak} executing at once, want more than 1`);
  });
});

test('under --serial threads012 gives the same stdout with one agent executing at a time', () => {
  runs(['--serial'], (i, peak, serial) => {
    assert.ok(serial, `run ${i}: the host line does not say serial`);
    assert.equal(peak, 1, `run ${i}: at most ${peak} executing at once under --serial, want 1`);
  });
});
