// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// One agent: a Worker that instantiates the guest over the shared memory and runs either `_start` (the first) or
// `mstart(arg)` (each spawned M). A spawn posts to the supervisor, which starts the Worker, so the spawning M goes on
// at once and its own event loop never has to turn.

import { parentPort, workerData } from 'node:worker_threads';
import { writeSync } from 'node:fs';
import { makeWASI, Exit } from '../wasi.js';

const { module, memory, kind, arg, args, env, ctl } = workerData;
const count = new Int32Array(ctl);

// The reached count: count[0] is the agents in guest code now, count[1] the most at once. An agent is in guest code
// from its entry to its return, except inside a blocking host call. A wait the guest makes itself
// (memory.atomic.wait32) is guest code to this count, so the count is an upper bound and the guest's own rendezvous
// line is the witness of parallelism.
function enter() {
  const now = Atomics.add(count, 0, 1) + 1;
  for (let peak = Atomics.load(count, 1); now > peak; peak = Atomics.load(count, 1)) {
    if (Atomics.compareExchange(count, 1, peak, now) === peak) break;
  }
}
function leave() {
  Atomics.sub(count, 0, 1);
}

const wasi = makeWASI({
  memory,
  args,
  env,
  write: (fd, b) => {
    for (let o = 0; o < b.length; ) o += writeSync(fd, b, o, b.length - o);
  },
  exit: (code) => parentPort.postMessage({ type: 'exit', code }),
  blocking: (fn) => {
    leave();
    try {
      return fn();
    } finally {
      enter();
    }
  },
});

const instance = new WebAssembly.Instance(module, {
  env: { memory },
  wasi_snapshot_preview1: wasi,
  burroughs: { spawn: (a) => parentPort.postMessage({ type: 'spawn', arg: a }) },
});

enter();
try {
  if (kind === 'start') instance.exports._start();
  else instance.exports.mstart(arg);
  parentPort.postMessage({ type: 'returned', kind });
} catch (e) {
  if (!(e instanceof Exit)) parentPort.postMessage({ type: 'trap', kind, message: String(e && e.message), stack: String(e && e.stack) });
} finally {
  leave();
}
