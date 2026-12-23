// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// Routing the guest's own futex waits through the host. A Go guest parks an idle M with `memory.atomic.wait32`, a
// guest instruction, so a host that counts the agents in guest code counts a parked M as executing, and a host that
// serialises its agents cannot let a parked M's turn go. This rewrite replaces each `memory.atomic.wait32` and
// `memory.atomic.wait64` with a call of an imported function, ("gothreads" "wait32_<offset>") or
// ("gothreads" "wait64_<offset>"), with the same operands and result. The host's import waits with `Atomics.wait` on
// the same shared memory, so the guest's `memory.atomic.notify` still wakes it.
//
// New function imports go after the existing ones, so every defined function's index moves up by their count. Every
// place a function index is written is rewritten to match: `call`, `return_call` and `ref.func` in code, the export
// section, the start section, and the element section's function lists. The `name` custom section is dropped, since
// its indices would be stale. Anything this decoder does not know (a SIMD instruction, an element segment of
// expressions) is refused by name rather than copied unread.

const SEC = { custom: 0, type: 1, import: 2, func: 3, export: 7, start: 8, elem: 9, code: 10 };

class Reader {
  constructor(b, p = 0) {
    this.b = b;
    this.p = p;
  }
  byte() {
    return this.b[this.p++];
  }
  u32() {
    let v = 0;
    let shift = 0;
    for (;;) {
      const x = this.b[this.p++];
      v |= (x & 0x7f) << shift;
      if ((x & 0x80) === 0) return v >>> 0;
      shift += 7;
      if (shift > 28) throw new Error(`waits: a u32 LEB at ${this.p} is too long`);
    }
  }
  skipLEB() {
    while (this.b[this.p++] & 0x80);
  }
  bytes(n) {
    const s = this.b.subarray(this.p, this.p + n);
    this.p += n;
    return s;
  }
  name() {
    return new TextDecoder().decode(this.bytes(this.u32()));
  }
}

class Writer {
  constructor() {
    this.parts = [];
    this.cur = [];
    this.n = 0;
  }
  byte(x) {
    this.cur.push(x);
    if (this.cur.length >= 65536) this.flush();
  }
  u32(v) {
    do {
      let x = v & 0x7f;
      v >>>= 7;
      if (v !== 0) x |= 0x80;
      this.byte(x);
    } while (v !== 0);
  }
  raw(u8) {
    this.flush();
    this.parts.push(u8);
  }
  name(s) {
    const b = new TextEncoder().encode(s);
    this.u32(b.length);
    this.raw(b);
  }
  flush() {
    if (this.cur.length) {
      this.parts.push(Uint8Array.from(this.cur));
      this.cur = [];
    }
  }
  done() {
    this.flush();
    let n = 0;
    for (const p of this.parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

function sections(b) {
  const r = new Reader(b, 8);
  const out = [];
  while (r.p < b.length) {
    const id = r.byte();
    const size = r.u32();
    out.push({ id, start: r.p, end: r.p + size });
    r.p += size;
  }
  return out;
}

// memarg reads a memory instruction's immediate: [align, offset], with a memory index when align's bit 6 is set.
function memarg(r) {
  const align = r.u32();
  if (align & 0x40) {
    const mem = r.u32();
    if (mem !== 0) throw new Error(`waits: a memory instruction names memory ${mem}`);
  }
  // The offset is a u64 LEB; Go's are small, and one past 2^32 is refused.
  let off = 0;
  let shift = 0;
  for (;;) {
    const x = r.byte();
    off += (x & 0x7f) * 2 ** shift;
    if ((x & 0x80) === 0) break;
    shift += 7;
  }
  if (off >= 2 ** 32) throw new Error(`waits: a memory offset ${off} is past 2^32`);
  return { align, off };
}

// rewriteBody re-emits one function body, routing waits to their imports and moving function indices. Bytes are
// copied in runs, and only a changed instruction is spliced in, so `copy` marks an instruction kept as it was.
function rewriteBody(b, start, end, ctx) {
  const r = new Reader(b, start);
  const w = new Writer();
  let run = start;
  const groups = r.u32();
  for (let i = 0; i < groups; i++) {
    r.u32();
    const t = r.byte();
    if (t === 0x63 || t === 0x64) throw new Error('waits: a typed reference local, which this decoder does not read');
  }
  const copy = () => {};
  const splice = (at) => {
    w.raw(b.subarray(run, at));
  };
  while (r.p < end) {
    const at = r.p;
    const op = r.byte();
    switch (op) {
      case 0x02:
      case 0x03:
      case 0x04: {
        const bt = r.b[r.p];
        if (bt === 0x40 || (bt >= 0x6f && bt <= 0x7f)) r.p++;
        else r.skipLEB(); // a type index, as an s33
        if (op === 0x03 && ctx.tick !== undefined) {
          // A loop header gets `call $tick` after it: a call of type [] -> [] is valid whatever the loop's params.
          splice(r.p);
          w.byte(0x10);
          w.u32(ctx.tick);
          run = r.p;
        } else copy(at);
        break;
      }
      case 0x0c:
      case 0x0d:
      case 0x20:
      case 0x21:
      case 0x22:
      case 0x23:
      case 0x24:
      case 0x25:
      case 0x26:
        r.u32();
        copy(at);
        break;
      case 0x0e: {
        const n = r.u32();
        for (let i = 0; i <= n; i++) r.u32();
        copy(at);
        break;
      }
      case 0x10:
      case 0x12:
      case 0xd2: {
        const f = r.u32();
        const nf = ctx.fn(f);
        if (nf !== f) {
          splice(at);
          w.byte(op);
          w.u32(nf);
          run = r.p;
        }
        break;
      }
      case 0x11:
      case 0x13:
        r.u32();
        r.u32();
        copy(at);
        break;
      case 0x1c: {
        const n = r.u32();
        r.p += n;
        copy(at);
        break;
      }
      case 0x3f:
      case 0x40:
        r.u32();
        copy(at);
        break;
      case 0x41:
      case 0x42:
        r.skipLEB();
        copy(at);
        break;
      case 0x43:
        r.p += 4;
        copy(at);
        break;
      case 0x44:
        r.p += 8;
        copy(at);
        break;
      case 0xd0:
        r.p++;
        copy(at);
        break;
      case 0xfc: {
        const sub = r.u32();
        if (sub <= 7) {
          // saturating truncations: no immediate
        } else if (sub === 8) {
          r.u32();
          r.u32();
        } else if (sub === 9 || sub === 11 || sub === 13 || (sub >= 15 && sub <= 17)) {
          r.u32();
        } else if (sub === 10 || sub === 12 || sub === 14) {
          r.u32();
          r.u32();
        } else {
          throw new Error(`waits: 0xfc ${sub}, which this decoder does not read`);
        }
        copy(at);
        break;
      }
      case 0xfd:
        throw new Error('waits: a SIMD instruction, which this decoder does not read');
      case 0xfe: {
        const sub = r.u32();
        if (sub === 0x03) {
          r.p++; // atomic.fence's reserved byte
          copy(at);
        } else if (sub === 0x01 || sub === 0x02) {
          const { off } = memarg(r);
          splice(at);
          w.byte(0x10);
          w.u32(ctx.wait(sub === 0x01 ? 32 : 64, off));
          run = r.p;
        } else if (sub === 0x00 || (sub >= 0x10 && sub <= 0x4e)) {
          memarg(r);
          copy(at);
        } else {
          throw new Error(`waits: 0xfe ${sub}, which this decoder does not read`);
        }
        break;
      }
      default:
        if (op >= 0x28 && op <= 0x3e) {
          memarg(r);
          copy(at);
        } else if (
          op <= 0x01 ||
          op === 0x05 ||
          op === 0x0b ||
          op === 0x0f ||
          op === 0x1a ||
          op === 0x1b ||
          op === 0xd1 ||
          (op >= 0x45 && op <= 0xc4)
        ) {
          copy(at);
        } else {
          throw new Error(`waits: opcode 0x${op.toString(16)} at ${at}, which this decoder does not read`);
        }
    }
  }
  if (r.p !== end) throw new Error('waits: a function body did not end where its size says');
  w.raw(b.subarray(run, end));
  return w.done();
}

// routeWaits returns the rewritten module and the wait imports it added, [{name, bits, offset}], in import order.
//
// With `ticks` set it also imports ("gothreads" "tick"), of type [] -> [], after the waits, and calls it at the head of
// every loop. That is the serial neuter's hand-off point (src/agentcore.js): Go's runtime spin-waits on another M with
// no host call (runtime.casgstatus, waiting out a scan bit a collector on another M holds), so a baton handed over only
// in blocking calls deadlocks, and a loop header is where every such spin passes.
export function routeWaits(bytes, { ticks = false } = {}) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const secs = sections(b);
  const get = (id) => secs.find((s) => s.id === id);

  // The imported function count, which every defined function's index is above.
  let nImportedFns = 0;
  const imp = get(SEC.import);
  if (imp) {
    const r = new Reader(b, imp.start);
    const n = r.u32();
    for (let i = 0; i < n; i++) {
      r.name();
      r.name();
      const kind = r.byte();
      if (kind === 0x00) {
        r.u32();
        nImportedFns++;
      } else if (kind === 0x01) {
        r.byte();
        const f = r.byte();
        r.u32();
        if (f & 1) r.u32();
      } else if (kind === 0x02) {
        const f = r.byte();
        r.u32();
        if (f & 1) r.u32();
      } else if (kind === 0x03) {
        r.byte();
        r.byte();
      } else throw new Error(`waits: import kind ${kind}`);
    }
  }

  // First pass over the code: which (bits, offset) waits exist, so the import count is known before any index moves.
  const code = get(SEC.code);
  if (!code) return { bytes: b, waits: [], ticks: false };
  const found = new Map();
  {
    const ctx = { fn: (f) => f, wait: (bits, off) => (found.set(`${bits}_${off}`, { bits, offset: off }), 0) };
    const r = new Reader(b, code.start);
    const n = r.u32();
    for (let i = 0; i < n; i++) {
      const size = r.u32();
      rewriteBody(b, r.p, r.p + size, ctx);
      r.p += size;
    }
  }
  const waits = [...found.values()].map((x) => ({ ...x, name: `wait${x.bits}_${x.offset}` }));
  if (waits.length === 0 && !ticks) return { bytes: b, waits, ticks };
  const k = waits.length + (ticks ? 1 : 0);
  const fn = (f) => (f >= nImportedFns ? f + k : f);

  // The types the imports need, appended to the type section: (i32, i32, i64) -> i32, (i32, i64, i64) -> i32 and
  // [] -> [].
  const typeSec = get(SEC.type);
  const tr = new Reader(b, typeSec.start);
  const nTypes = tr.u32();
  const t32 = nTypes;
  const t64 = nTypes + 1;
  const tTick = nTypes + 2;
  const waitIdx = new Map(waits.map((x, i) => [`${x.bits}_${x.offset}`, nImportedFns + i]));
  const ctx = {
    fn,
    wait: (bits, off) => waitIdx.get(`${bits}_${off}`),
    tick: ticks ? nImportedFns + waits.length : undefined,
  };

  const out = new Writer();
  out.raw(b.subarray(0, 8));
  const emit = (id, payload) => {
    out.byte(id);
    out.u32(payload.length);
    out.raw(payload);
  };
  for (const s of secs) {
    const body = b.subarray(s.start, s.end);
    if (s.id === SEC.custom) {
      if (new Reader(b, s.start).name() === 'name') continue;
      emit(s.id, body);
    } else if (s.id === SEC.type) {
      const w = new Writer();
      w.u32(nTypes + 3);
      w.raw(b.subarray(tr.p, s.end));
      w.raw(Uint8Array.of(0x60, 3, 0x7f, 0x7f, 0x7e, 1, 0x7f)); // (i32, i32, i64) -> i32
      w.raw(Uint8Array.of(0x60, 3, 0x7f, 0x7e, 0x7e, 1, 0x7f)); // (i32, i64, i64) -> i32
      w.raw(Uint8Array.of(0x60, 0, 0)); // [] -> []
      emit(s.id, w.done());
    } else if (s.id === SEC.import) {
      const r = new Reader(b, s.start);
      const n = r.u32();
      const rest = b.subarray(r.p, s.end);
      // Function imports keep their indices only if the new ones come after them all: they are appended, and
      // non-function imports do not take function indices.
      const w = new Writer();
      w.u32(n + k);
      w.raw(rest);
      for (const x of waits) {
        w.name('gothreads');
        w.name(x.name);
        w.byte(0x00);
        w.u32(x.bits === 32 ? t32 : t64);
      }
      if (ticks) {
        w.name('gothreads');
        w.name('tick');
        w.byte(0x00);
        w.u32(tTick);
      }
      emit(s.id, w.done());
    } else if (s.id === SEC.export) {
      const r = new Reader(b, s.start);
      const n = r.u32();
      const w = new Writer();
      w.u32(n);
      for (let i = 0; i < n; i++) {
        w.name(r.name());
        const kind = r.byte();
        const idx = r.u32();
        w.byte(kind);
        w.u32(kind === 0x00 ? fn(idx) : idx);
      }
      emit(s.id, w.done());
    } else if (s.id === SEC.start) {
      const w = new Writer();
      w.u32(fn(new Reader(b, s.start).u32()));
      emit(s.id, w.done());
    } else if (s.id === SEC.elem) {
      const r = new Reader(b, s.start);
      const n = r.u32();
      const w = new Writer();
      w.u32(n);
      for (let i = 0; i < n; i++) {
        const flags = r.u32();
        w.u32(flags);
        if (flags > 3) throw new Error(`waits: element segment ${i} has flags ${flags}, a list of expressions`);
        const from = r.p;
        if (flags === 2) r.u32(); // table index
        if (flags === 0 || flags === 2) {
          // The offset expression: i32.const n or global.get n, then end. The immediate is decoded as a LEB, since one
          // of its bytes can be 0x0b.
          for (let op = r.byte(); op !== 0x0b; op = r.byte()) {
            if (op !== 0x41 && op !== 0x23) throw new Error(`waits: element segment ${i}'s offset uses opcode 0x${op.toString(16)}`);
            r.skipLEB();
          }
        }
        if (flags !== 0) r.byte(); // elemkind
        w.raw(b.subarray(from, r.p));
        const m = r.u32();
        w.u32(m);
        for (let j = 0; j < m; j++) w.u32(fn(r.u32()));
      }
      emit(s.id, w.done());
    } else if (s.id === SEC.code) {
      const r = new Reader(b, s.start);
      const n = r.u32();
      const w = new Writer();
      w.u32(n);
      for (let i = 0; i < n; i++) {
        const size = r.u32();
        const nb = rewriteBody(b, r.p, r.p + size, ctx);
        r.p += size;
        w.u32(nb.length);
        w.raw(nb);
      }
      emit(s.id, w.done());
    } else {
      emit(s.id, body);
    }
  }
  return { bytes: out.done(), waits, ticks };
}

// waitImports returns the "gothreads" import object for a routed module: each wait waits on the shared memory with
// `Atomics.wait`, inside `blocking`, and answers as the instruction does: 0 woken, 1 not equal, 2 timed out.
export function waitImports(waits, memory, blocking) {
  const answer = { ok: 0, 'not-equal': 1, 'timed-out': 2 };
  const imports = {};
  for (const { name, bits, offset } of waits) {
    imports[name] = (addr, expected, timeout) => {
      const a = (addr >>> 0) + offset;
      if (a % (bits / 8) !== 0) throw new WebAssembly.RuntimeError(`unaligned atomic: ${name} at ${a}`);
      const ms = timeout < 0n ? Infinity : Number(timeout) / 1e6;
      const r =
        bits === 32
          ? blocking(() => Atomics.wait(new Int32Array(memory.buffer), a >>> 2, expected, ms))
          : blocking(() => Atomics.wait(new BigInt64Array(memory.buffer), a >>> 3, expected, ms));
      return answer[r];
    };
  }
  return imports;
}
