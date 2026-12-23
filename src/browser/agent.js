// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// One agent in a browser: a module Worker that instantiates the guest over the shared memory and runs `_start` or
// `mstart(arg)`. Its writes and its spawns are posted to the page, which runs no guest code (D1's T-2). It is
// src/node/agent.js with the page in place of Node's supervisor, and a posted write in place of a file descriptor.

import { makeWASI, Exit } from '../wasi.js';

self.onmessage = ({ data }) => {
  const { module, memory, kind, arg, args, env, ctl } = data;
  const count = new Int32Array(ctl);
  const enter = () => {
    const now = Atomics.add(count, 0, 1) + 1;
    for (let peak = Atomics.load(count, 1); now > peak; peak = Atomics.load(count, 1)) {
      if (Atomics.compareExchange(count, 1, peak, now) === peak) break;
    }
  };
  const leave = () => Atomics.sub(count, 0, 1);

  const wasi = makeWASI({
    memory,
    args,
    env,
    write: (fd, b) => self.postMessage({ type: 'write', fd, bytes: b }, [b.buffer]),
    exit: (code) => self.postMessage({ type: 'exit', code }),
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
    burroughs: { spawn: (a) => self.postMessage({ type: 'spawn', arg: a }) },
  });
  enter();
  try {
    if (kind === 'start') instance.exports._start();
    else instance.exports.mstart(arg);
    self.postMessage({ type: 'returned', kind });
  } catch (e) {
    if (!(e instanceof Exit)) self.postMessage({ type: 'trap', kind, message: String(e && e.message) });
  } finally {
    leave();
  }
};
