// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// prepare turns the guest's bytes into what every agent needs: the guest's own futex waits routed through the host
// (src/waits.js), its memory made an import with a first and a later variant (src/rewrite.js), and the one shared
// memory, whose maximum is the module's or maxPages, whichever is lower (D1's M-1: a reservation of the module's 4 GiB
// can fail on a memory-constrained device).

import { routeWaits } from './waits.js';
import { rewrite } from './rewrite.js';

//
// With `serial` set, every loop header also calls the serial neuter's hand-off point (routeWaits's `ticks`).
export function prepare(bytes, maxPages = 16384, { serial = false } = {}) {
  const { bytes: routed, waits } = routeWaits(bytes, { ticks: serial });
  const { first, later, limits } = rewrite(routed);
  const maximum = Math.min(limits.max ?? maxPages, maxPages);
  const memory = new WebAssembly.Memory({ initial: limits.min, maximum, shared: true });
  return { first, later, waits, memory };
}
