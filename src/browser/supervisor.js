// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// The page's supervisor: the browser twin of src/node/host.js. It runs no guest code, because a page's main thread
// may not wait (D1's T-2). It needs a cross-origin-isolated page, since a shared memory is a SharedArrayBuffer.
//
// It exports run(url, opts), which resolves to {code, stdout, stderr, started, peak, why}.

import { rewrite } from '../rewrite.js';

const agentURL = new URL('./agent.js', import.meta.url);

export async function run(url, { args = [], env = [], maxPages = 16384 } = {}) {
  if (!crossOriginIsolated) throw new Error('supervisor: the page is not cross-origin isolated, so it has no SharedArrayBuffer');
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const { first, later, limits } = rewrite(bytes);
  const maximum = Math.min(limits.max ?? maxPages, maxPages);
  const memory = new WebAssembly.Memory({ initial: limits.min, maximum, shared: true });
  // Compiled asynchronously: a page's main thread may not compile a large module synchronously.
  const [firstModule, laterModule] = await Promise.all([WebAssembly.compile(first), WebAssembly.compile(later)]);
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
      resolve({ code, why, stdout: text(1), stderr: text(2), started, peak: Atomics.load(count, 1) });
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
      w.postMessage({ module, memory, kind, arg, args: argv, env, ctl });
    };
    start('start', firstModule, 0);
  });
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
