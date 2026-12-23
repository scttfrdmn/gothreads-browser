# gothreads-browser

A JavaScript host for threaded Go WebAssembly: the `wasip1` modules that a threaded Go port builds run here with one
Web Worker per OS thread, a shared `WebAssembly.Memory` as their memory, and `Atomics.wait` / `notify` as their futex.
It runs in Node first, and then in browsers.

**Status: a recon spike, at 0.x.** It exists to answer whether a threaded Go program can run in a browser with the
semantics it has on a native host, and to name every place it cannot. Nothing here is stable.

## What it hosts

A module whose threads start through the `"burroughs" "spawn"` import and an exported `mstart` entry point, over a
shared memory, plus the preview-1 (`wasi_snapshot_preview1`) functions a Go program imports. That is the threaded
preview-1 door [Burroughs](https://github.com/scttfrdmn/burroughs) serves natively. This host is separate from
Burroughs. Burroughs is a native Wasm runtime in pure Go and does not run in browsers (its contract's §1, second
non-goal). This repository is a different host for the same guests.

## What judges it

- **Oracle:** stock Go's output for the same program, run natively.
- **Requirements:** the threaded profile's rows of Burroughs's host-clause census, mapped to browser primitives in its
  recon ([burroughs#1856](https://github.com/scttfrdmn/burroughs/issues/1856)). Each is held here, or recorded as a
  gap with its reason.
- **Reached:** the peak number of Workers executing guest code at once. It must be above 1, and exactly 1 under
  `--serial`, its neuter, with the output unchanged. The guest's futex waits are routed through the host so that a
  parked M is not counted. The neuter hands one baton between the agents, at blocking calls and at loop headers
  (`src/agentcore.js`).

Burroughs's test lanes do not judge this host, and this host's results are not Burroughs's.

## Shape

- A **supervisor** that runs no guest code. On a page's main thread a wait traps, so every M runs in a Worker.
- **Workers**, each instantiating the module over the one shared memory. The guest defines its memory, so the module
  is rewritten before instantiation: its memory becomes an import, and every instance after the first skips the data
  segments.
- **Host state in `SharedArrayBuffer`s**, or owned by the supervisor and reached by proxy with the caller waiting.
  JS state is per Worker.

A page needs cross-origin isolation for a `SharedArrayBuffer`:
- `Cross-Origin-Opener-Policy: same-origin`;
- `Cross-Origin-Embedder-Policy: require-corp` or `credentialless`.

Node needs neither.

## License

Apache 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
