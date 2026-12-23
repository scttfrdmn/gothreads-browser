// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// One agent's body, shared by the Node and browser agents: instantiate the guest over the shared memory and run
// `_start` (the first agent) or `mstart(arg)` (each spawned M).
//
// **The reached count.** ctl's word 0 is the agents in guest code now, and word 1 the most at once. An agent is in
// guest code from its entry to its return, except inside a blocking host call. The guest's own futex waits are routed
// through the host (src/waits.js), so a parked M is in a blocking host call, and the count is the agents actually
// executing.
//
// **The serial neuter.** With `serial` set, an agent holds a baton whenever it is in guest code. It gives it up in
// every blocking host call, the guest's futex waits included, and at a loop header (`tick`) when another agent is
// queued. So at most one agent executes at a time, and the most at once reads 1. The loop headers are needed: Go's
// runtime spin-waits on another M with no host call (runtime.casgstatus, waiting out a scan bit a collector on another
// M holds), and a baton handed over only in blocking calls deadlocked there.
//
// Under it the guest's own rendezvous still meets, because a time-sliced baton deschedules a spinner mid-spin, which
// the rendezvous's premise rules out. So here the host's count, not the guest's rendezvous line, is the reached
// measure.

import { makeWASI, Exit } from './wasi.js';
import { waitImports } from './waits.js';

export function runAgent({ module, memory, kind, arg, args, env, ctl, waits, serial, post, write }) {
  const count = new Int32Array(ctl);
  // The baton is a ticket lock (word 2 the next ticket, word 3 the one served), so it is handed over in arrival
  // order. A test-and-set baton starved the run: an agent whose blocking call returned at once (a zero sleep, a wait
  // whose value had already moved) gave it up and took it back before the agent it had just woken could, so a guest
  // polling for another M's progress kept the only baton that progress needed.
  const take = () => {
    const ticket = Atomics.add(count, 2, 1);
    for (let served = Atomics.load(count, 3); served !== ticket; served = Atomics.load(count, 3)) {
      Atomics.wait(count, 3, served);
    }
  };
  const give = () => {
    Atomics.add(count, 3, 1);
    Atomics.notify(count, 3);
  };
  const enter = () => {
    if (serial) take();
    const now = Atomics.add(count, 0, 1) + 1;
    for (let peak = Atomics.load(count, 1); now > peak; peak = Atomics.load(count, 1)) {
      if (Atomics.compareExchange(count, 1, peak, now) === peak) break;
    }
  };
  const leave = () => {
    Atomics.sub(count, 0, 1);
    if (serial) give();
  };
  const blocking = (fn) => {
    leave();
    try {
      return fn();
    } finally {
      enter();
    }
  };

  // tick is the serial neuter's hand-off point, called at every loop header (src/waits.js). Every 1024th call, if
  // another agent holds a ticket (more tickets issued than the holder's and the served one), the holder goes to the
  // back of the queue.
  let ticks = 0;
  const tick = () => {
    if ((++ticks & 1023) !== 0) return;
    if (Atomics.load(count, 2) - Atomics.load(count, 3) > 1) {
      leave();
      enter();
    }
  };

  const wasi = makeWASI({ memory, args, env, write, exit: (code) => post({ type: 'exit', code }), blocking });
  const gothreads = waitImports(waits, memory, blocking);
  if (serial) gothreads.tick = tick;
  const instance = new WebAssembly.Instance(module, {
    env: { memory },
    wasi_snapshot_preview1: wasi,
    burroughs: { spawn: (a) => post({ type: 'spawn', arg: a }) },
    gothreads,
  });
  enter();
  try {
    if (kind === 'start') instance.exports._start();
    else instance.exports.mstart(arg);
    post({ type: 'returned', kind });
  } catch (e) {
    if (!(e instanceof Exit)) post({ type: 'trap', kind, message: String(e && e.message) });
  } finally {
    leave();
  }
}
