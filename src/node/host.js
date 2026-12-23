#!/usr/bin/env node
// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// The Node supervisor: it rewrites and compiles the guest, makes the shared memory, starts `_start` in a Worker,
// starts a Worker for every spawn, and ends the process at the guest's exit. It runs no guest code itself, which is
// the shape a browser page needs, where the main thread may not wait (D1's T-2).
//
//   node src/node/host.js [--serial] [--max-pages N] guest.wasm [guest args...]
//
// --serial is the reached count's neuter (src/agentcore.js): at most one agent executes guest code at a time.
//
// The guest's stdout and stderr are its own. The host's one line, on stderr at exit, is
// "gothreads: <started> agent(s) started; at most <peak> executing guest code at once".

import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { prepare } from '../prepare.js';

const agentURL = new URL('./agent.js', import.meta.url);

export function run(wasmPath, { args = [], env = [], maxPages = 16384, serial = false, report = true } = {}) {
  const p = prepare(readFileSync(wasmPath), maxPages, { serial });
  const firstModule = new WebAssembly.Module(p.first);
  const laterModule = new WebAssembly.Module(p.later);
  const ctl = new SharedArrayBuffer(16);
  const count = new Int32Array(ctl);
  const argv = [basename(wasmPath), ...args];
  const workers = new Set();
  let started = 0;

  return new Promise((resolve) => {
    let done = false;
    const finish = (code, why) => {
      if (done) return;
      done = true;
      if (report) {
        process.stderr.write(`gothreads: ${started} agent(s) started; at most ${Atomics.load(count, 1)} executing guest code at once${serial ? ' (serial)' : ''}${why ? `; ${why}` : ''}\n`);
      }
      for (const w of workers) w.terminate();
      resolve(code);
    };
    const start = (kind, module, arg) => {
      const workerData = { module, memory: p.memory, kind, arg, args: argv, env, ctl, waits: p.waits, serial };
      const w = new Worker(agentURL, { workerData });
      started++;
      workers.add(w);
      w.on('message', (m) => {
        if (m.type === 'spawn') start('m', laterModule, m.arg);
        else if (m.type === 'exit') finish(m.code);
        else if (m.type === 'trap') finish(1, `a trap in the ${m.kind === 'start' ? '_start' : 'mstart'} agent: ${m.message}`);
        else if (m.type === 'returned' && m.kind === 'start') finish(0);
      });
      w.on('error', (e) => finish(1, `an agent failed: ${e && e.stack}`));
      w.on('exit', () => workers.delete(w));
    };
    start('start', firstModule, 0);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  let maxPages = 16384;
  let serial = false;
  for (;;) {
    if (argv[0] === '--max-pages') {
      maxPages = Number(argv[1]);
      argv.splice(0, 2);
    } else if (argv[0] === '--serial') {
      serial = true;
      argv.shift();
    } else break;
  }
  if (argv.length === 0) {
    process.stderr.write('usage: host.js [--serial] [--max-pages N] guest.wasm [args...]\n');
    process.exit(2);
  }
  const env = Object.entries(process.env)
    .filter(([k]) => k.startsWith('GUEST_'))
    .map(([k, v]) => `${k.slice(6)}=${v}`);
  run(argv[0], { args: argv.slice(1), env, maxPages, serial }).then((code) => process.exit(code));
}
