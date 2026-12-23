# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). It is at 0.x, and stays there.

## [Unreleased]

### Added
- **The reached count, and its neuter.** The host counts the agents executing guest code at once. In 20 of 20 Node
  runs and 10 of 10 Chrome runs of threads012 the most at once is 4, with stdout byte-identical to stock Go's. Under
  `--serial` it is 1 in 20 of 20 and 10 of 10, with the same stdout.
  - **The guest's futex waits go through the host** (`src/waits.js`). Each `memory.atomic.wait32` or `wait64` becomes
    a call of an imported function that waits with `Atomics.wait` on the same memory. Without this, a parked M is
    counted as executing. The rewrite decodes every instruction and moves every function index the new imports
    shift.
  - **`--serial` hands one baton between the agents.** It is a ticket lock, given up in every blocking host call and,
    when another agent is queued, at a loop header, where the rewrite adds a call of `gothreads.tick`.
    - A baton given up only in blocking calls deadlocked. One M spun in `runtime.casgstatus` waiting for a scan bit
      that a collector on a queued M held.
    - A test-and-set baton would starve a queued agent, because an agent whose blocking call returned at once took the
      baton back first.
  - **Under `--serial` the guest's own rendezvous still prints "met".** A time-sliced baton deschedules a spinner
    mid-spin, which the rendezvous's premise rules out. So on this host the reached measure is the host's count, not
    the rendezvous line.
  - `src/agentcore.js` holds the agent body that both hosts share, and `src/prepare.js` holds the module preparation.
- **It runs in headless Chrome too, with stock Go's stdout.** The page's supervisor (`src/browser/supervisor.js`) is
  the Node one's twin. It compiles asynchronously, because a page's main thread may not compile a large module
  synchronously, and it collects the agents' writes by message. `scripts/chrome.js` serves the repository with
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, loads the page in
  headless Chrome, and takes the result the page posts back.
  - threads012's stdout is stock Go's byte for byte in 10 of 10 runs, with its rendezvous met (Google Chrome
    159.0.8154.113, the installed one, darwin/arm64).
  - The clocks are `performance`'s in both hosts.
- **A threaded Go guest runs in Node, with stock Go's stdout.** The supervisor (`src/node/host.js`) runs no guest
  code. Each agent is a Worker over one shared `WebAssembly.Memory`, and a spawn posts to the supervisor, which starts
  the next Worker.
  - The module is rewritten before instantiation (`src/rewrite.js`): its defined memory becomes an import, and every
    instance after the first has its data segments made passive.
  - A minimal preview-1 serves the guest's 15 imports (`src/wasi.js`). A clock wait is `Atomics.wait` on a
    Worker-private buffer, and bytes cross through unshared copies.
  - threads012, copied from Burroughs's tree, prints *"rendezvous met: 3 of 4 workers spinning at once"*. Its stdout
    is stock Go's byte for byte in 30 of 30 runs (darwin/arm64, Node 26.15.1).
- The repository: its README, licence and notice. It is created for the browser recon's spike (D2,
  [burroughs#1857](https://github.com/scttfrdmn/burroughs/issues/1857)).
