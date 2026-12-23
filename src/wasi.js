// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// A minimal preview-1 (wasi_snapshot_preview1) for a Go guest whose agents are Workers over one shared memory. Every
// function runs on the calling Worker's own thread, so it may block that Worker and no other (D1's H-1).
//
// - Views are made per call from `memory.buffer`: after a grow the old views keep their old length (D1's M-1).
// - Bytes leave or enter guest memory through an unshared copy: some APIs refuse a view on a SharedArrayBuffer.
// - A clock wait is `Atomics.wait` with a timeout on a Worker-private SharedArrayBuffer, so the timer machinery never
//   writes guest memory (D1's SP-3).

const ESUCCESS = 0;
const EBADF = 8;
const EINVAL = 28;
const ENOSYS = 52;

const FILETYPE_CHARACTER_DEVICE = 2;

const EVENTTYPE_CLOCK = 0;
const EVENTTYPE_FD_READ = 1;
const EVENTTYPE_FD_WRITE = 2;

export class Exit extends Error {
  constructor(code) {
    super(`proc_exit(${code})`);
    this.code = code;
  }
}

// makeWASI returns the preview-1 import object. `host` supplies:
//   memory          the shared WebAssembly.Memory;
//   args, env       string arrays;
//   write(fd, u8)   a synchronous write of an unshared Uint8Array to fd 1 or 2;
//   exit(code)      reports the exit to the supervisor; proc_exit then throws Exit to unwind this Worker;
//   blocking(fn)    runs fn as a blocking host call, so the reached count can leave this Worker out while it waits.
export function makeWASI(host) {
  const { memory } = host;
  const view = () => new DataView(memory.buffer);
  const bytes = () => new Uint8Array(memory.buffer);
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const enc = new TextEncoder();

  const strings = (list, ptrs, buf) => {
    const v = view();
    const m = bytes();
    let off = buf;
    list.forEach((s, i) => {
      const b = enc.encode(s + '\0');
      v.setUint32(ptrs + 4 * i, off, true);
      m.set(b, off);
      off += b.length;
    });
    return ESUCCESS;
  };
  const sizes = (list, countPtr, sizePtr) => {
    const v = view();
    v.setUint32(countPtr, list.length, true);
    v.setUint32(sizePtr, list.reduce((n, s) => n + enc.encode(s).length + 1, 0), true);
    return ESUCCESS;
  };

  // Realtime is the wall clock; monotonic, and the process and thread clocks with it, is `performance`'s, which Node
  // and browsers both have. A cross-origin-isolated page coarsens it to a few microseconds.
  const now = (id) => {
    if (id === 0) return BigInt(Date.now()) * 1_000_000n;
    return BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6));
  };

  return {
    args_sizes_get: (c, s) => sizes(host.args, c, s),
    args_get: (p, b) => strings(host.args, p, b),
    environ_sizes_get: (c, s) => sizes(host.env, c, s),
    environ_get: (p, b) => strings(host.env, p, b),

    clock_time_get: (id, _precision, out) => {
      if (id > 3) return EINVAL;
      view().setBigUint64(out, now(id), true);
      return ESUCCESS;
    },

    fd_write: (fd, iovs, n, nwritten) => {
      if (fd !== 1 && fd !== 2) return EBADF;
      const v = view();
      const m = bytes();
      let total = 0;
      for (let i = 0; i < n; i++) {
        const ptr = v.getUint32(iovs + 8 * i, true);
        const len = v.getUint32(iovs + 8 * i + 4, true);
        if (len === 0) continue;
        host.write(fd, m.slice(ptr, ptr + len)); // slice copies out of the shared buffer
        total += len;
      }
      view().setUint32(nwritten, total, true);
      return ESUCCESS;
    },

    random_get: (buf, len) => {
      const tmp = new Uint8Array(len);
      for (let o = 0; o < len; o += 65536) crypto.getRandomValues(tmp.subarray(o, Math.min(len, o + 65536)));
      bytes().set(tmp, buf);
      return ESUCCESS;
    },

    // poll_oneoff serves the clock subscriptions a Go guest makes (runtime.usleep) by sleeping until the earliest, and
    // answers a write subscription on fd 1 or 2 as ready at once. A read subscription has nothing to read here: it is
    // answered with EBADF, which stdin's absence is.
    poll_oneoff: (inPtr, outPtr, nsubs, neventsPtr) => {
      if (nsubs === 0) return EINVAL;
      const v = view();
      const events = [];
      let wait = null; // the earliest clock deadline's relative ns, and its subscription
      for (let i = 0; i < nsubs; i++) {
        const s = inPtr + 48 * i;
        const userdata = v.getBigUint64(s, true);
        const tag = v.getUint8(s + 8);
        if (tag === EVENTTYPE_CLOCK) {
          const id = v.getUint32(s + 16, true);
          const timeout = v.getBigUint64(s + 24, true);
          const abs = (v.getUint16(s + 40, true) & 1) === 1;
          let rel = abs ? timeout - now(id) : timeout;
          if (rel < 0n) rel = 0n;
          if (wait === null || rel < wait.rel) wait = { rel, userdata };
        } else if (tag === EVENTTYPE_FD_READ || tag === EVENTTYPE_FD_WRITE) {
          const fd = v.getUint32(s + 16, true);
          const ok = tag === EVENTTYPE_FD_WRITE && (fd === 1 || fd === 2);
          events.push({ userdata, error: ok ? ESUCCESS : EBADF, type: tag });
        } else {
          return EINVAL;
        }
      }
      if (events.length === 0 && wait !== null) {
        const ms = Number(wait.rel) / 1e6;
        host.blocking(() => Atomics.wait(sleeper, 0, 0, ms));
        events.push({ userdata: wait.userdata, error: ESUCCESS, type: EVENTTYPE_CLOCK });
      }
      const w = view();
      events.forEach((e, i) => {
        const o = outPtr + 32 * i;
        w.setBigUint64(o, e.userdata, true);
        w.setUint16(o + 8, e.error, true);
        w.setUint8(o + 10, e.type);
        w.setBigUint64(o + 16, 0n, true);
        w.setUint16(o + 24, 0, true);
      });
      w.setUint32(neventsPtr, events.length, true);
      return ESUCCESS;
    },

    fd_close: (fd) => (fd <= 2 ? ESUCCESS : EBADF),
    fd_fdstat_get: (fd, out) => {
      if (fd > 2) return EBADF;
      const v = view();
      v.setUint8(out, FILETYPE_CHARACTER_DEVICE);
      v.setUint16(out + 2, 0, true);
      v.setBigUint64(out + 8, 0n, true);
      v.setBigUint64(out + 16, 0n, true);
      return ESUCCESS;
    },
    fd_fdstat_set_flags: (fd) => (fd <= 2 ? ESUCCESS : EBADF),
    fd_prestat_get: () => EBADF, // no preopens
    fd_prestat_dir_name: () => EBADF,

    proc_exit: (code) => {
      host.exit(code);
      throw new Exit(code);
    },
  };
}

// ENOSYS is what an import the guest names and this shim does not serve answers; the host fills those in by name.
export { ENOSYS };
