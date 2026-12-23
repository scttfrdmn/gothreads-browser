// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// The module rewrite: every Worker instantiates the guest over one shared memory, and the guest defines its memory,
// so before any instantiation the defined memory becomes an import ("env" "memory", with the same limits). Two
// variants are made: the first instance's, whose active data segments initialise the memory, and every later
// instance's, whose data segments are made passive, so instantiating it does not re-run them over a running heap.

const SEC_IMPORT = 2;
const SEC_MEMORY = 5;
const SEC_DATA = 11;

function readU32(b, p) {
  let v = 0;
  let shift = 0;
  for (;;) {
    const byte = b[p++];
    v |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 28) throw new Error(`rewrite: a u32 LEB at ${p} is too long`);
  }
  return [v >>> 0, p];
}

function u32(v) {
  const out = [];
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return Uint8Array.from(out);
}

function name(s) {
  const b = new TextEncoder().encode(s);
  return concat([u32(b.length), b]);
}

function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// sections splits a module into [{id, start, end}] over its payloads, in order.
function sections(b) {
  if (b[0] !== 0x00 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) throw new Error('rewrite: not a Wasm module');
  const out = [];
  let p = 8;
  while (p < b.length) {
    const id = b[p++];
    let size;
    [size, p] = readU32(b, p);
    out.push({ id, start: p, end: p + size });
    p += size;
  }
  if (p !== b.length) throw new Error('rewrite: the last section overruns the module');
  return out;
}

// limits reads a memory type's limits at p.
function limits(b, p) {
  const flags = b[p++];
  let min;
  let max;
  [min, p] = readU32(b, p);
  if (flags & 0x01) [max, p] = readU32(b, p);
  return { flags, min, max };
}

function encodeLimits({ flags, min, max }) {
  return concat([Uint8Array.of(flags), u32(min), flags & 0x01 ? u32(max) : new Uint8Array(0)]);
}

// skipConstExpr returns the offset just past a data offset's constant expression, `i32.const n` or `global.get n`
// then `end` (0x0b). Each immediate is a LEB and is skipped as one, so a 0x0b inside it does not end the scan.
function skipConstExpr(b, p) {
  for (;;) {
    const op = b[p++];
    if (op === 0x0b) return p;
    if (op !== 0x41 && op !== 0x42 && op !== 0x23) {
      throw new Error(`rewrite: a data offset uses opcode 0x${op.toString(16)}, which this rewrite does not read`);
    }
    while (b[p++] & 0x80);
  }
}

// passiveData rewrites a data section's payload so that every active segment for memory 0 is passive.
function passiveData(b, s) {
  let p = s.start;
  let count;
  [count, p] = readU32(b, p);
  const parts = [u32(count)];
  const passive = Uint8Array.of(0x01);
  for (let i = 0; i < count; i++) {
    let flags;
    [flags, p] = readU32(b, p);
    if (flags === 0) {
      p = skipConstExpr(b, p);
    } else if (flags === 2) {
      let mem;
      [mem, p] = readU32(b, p);
      if (mem !== 0) throw new Error(`rewrite: data segment ${i} targets memory ${mem}`);
      p = skipConstExpr(b, p);
    } else if (flags !== 1) {
      throw new Error(`rewrite: data segment ${i} has flags ${flags}`);
    }
    const lenAt = p;
    let len;
    [len, p] = readU32(b, p);
    parts.push(passive, b.subarray(lenAt, p + len));
    p += len;
  }
  if (p !== s.end) throw new Error('rewrite: the data section did not end where its size says');
  return concat(parts);
}

function section(id, payload) {
  return concat([Uint8Array.of(id), u32(payload.length), payload]);
}

// rewrite returns {first, later, limits}: the two variants' bytes, and the guest memory's declared limits.
export function rewrite(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const secs = sections(b);
  const mem = secs.filter((s) => s.id === SEC_MEMORY);
  if (mem.length !== 1) throw new Error(`rewrite: want one memory section, found ${mem.length}`);
  let [n, p] = readU32(b, mem[0].start);
  if (n !== 1) throw new Error(`rewrite: want one defined memory, found ${n}`);
  const lim = limits(b, p);
  if (!(lim.flags & 0x02)) throw new Error('rewrite: the guest memory is not shared');
  const memImport = concat([name('env'), name('memory'), Uint8Array.of(0x02), encodeLimits(lim)]);

  const build = (data) => {
    const parts = [b.subarray(0, 8)];
    let imported = false;
    for (const s of secs) {
      if (s.id === SEC_MEMORY) continue; // the defined memory is now the import
      if (s.id === SEC_IMPORT) {
        let [count, q] = readU32(b, s.start);
        parts.push(section(SEC_IMPORT, concat([u32(count + 1), b.subarray(q, s.end), memImport])));
        imported = true;
        continue;
      }
      if (!imported && s.id !== 0 && s.id > SEC_IMPORT) {
        parts.push(section(SEC_IMPORT, concat([u32(1), memImport])));
        imported = true;
      }
      if (s.id === SEC_DATA && data === 'passive') {
        parts.push(section(SEC_DATA, passiveData(b, s)));
        continue;
      }
      parts.push(section(s.id, b.subarray(s.start, s.end)));
    }
    return concat(parts);
  };
  return { first: build('active'), later: build('passive'), limits: lim };
}
