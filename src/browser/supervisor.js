// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// The page's supervisor: the browser twin of src/node/host.js. It runs no guest code, because a page's main thread
// may not wait (D1's T-2). It needs a cross-origin-isolated page, since a shared memory is a SharedArrayBuffer.
//
// It exports run(url, opts), which resolves to {code, stdout, stderr, started, peak, why}. opts.serial is the reached
// count's neuter (src/agentcore.js).

import { prepare } from '../prepare.js';

const agentURL = new URL('./agent.js', import.meta.url);

export async function run(url, { args = [], env = [], maxPages = 16384, serial = false } = {}) {
  if (!crossOriginIsolated) throw new Error('supervisor: the page is not cross-origin isolated, so it has no SharedArrayBuffer');
  const p = prepare(new Uint8Array(await (await fetch(url)).arrayBuffer()), maxPages, { serial });
  // Compiled asynchronously: a page's main thread may not compile a large module synchronously.
  const [firstModule, laterModule] = await Promise.all([WebAssembly.compile(p.first), WebAssembly.compile(p.later)]);
  const ctl = new SharedArrayBuffer(16);
  const count = new Int32Array(ctl);
  const argv = [url.split('/').pop(), ...args];
  const out = { 1: [], 2: [] };
  const workers = new Set();
  let started = 0;

  return new Promise((resolve) => {
    let done = false;
    const finish = (code, why) => {
      if (done) return;
      done = true;
      for (const w of workers) w.terminate();
      const text = (fd) => new TextDecoder().decode(concat(out[fd]));
      resolve({ code, why, serial, stdout: text(1), stderr: text(2), started, peak: Atomics.load(count, 1) });
    };
    const start = (kind, module, arg) => {
      const w = new Worker(agentURL, { type: 'module' });
      started++;
      workers.add(w);
      w.onmessage = ({ data: m }) => {
        if (m.type === 'write') out[m.fd].push(m.bytes);
        else if (m.type === 'spawn') start('m', laterModule, m.arg);
        else if (m.type === 'exit') finish(m.code);
        else if (m.type === 'trap') finish(1, `a trap in the ${m.kind === 'start' ? '_start' : 'mstart'} agent: ${m.message}`);
        else if (m.type === 'returned' && m.kind === 'start') finish(0);
      };
      w.onerror = (e) => finish(1, `an agent failed: ${e.message}`);
      w.postMessage({ module, memory: p.memory, kind, arg, args: argv, env, ctl, waits: p.waits, serial });
    };
    start('start', firstModule, 0);
  });
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}
