# CLAUDE.md — gothreads-browser

A JavaScript host (Node, then browsers) for threaded Go `wasip1` modules: Workers as threads, one shared
`WebAssembly.Memory`, and `Atomics` as the futex. It is the browser recon's spike (row D2 of Burroughs's v0.25.0 plan,
[burroughs#1857](https://github.com/scttfrdmn/burroughs/issues/1857)), and its requirements are D1's map
([burroughs#1856](https://github.com/scttfrdmn/burroughs/issues/1856)).

## Rules

- **It is a separate host, outside Burroughs.** Burroughs's lanes do not judge it, and nothing here goes into
  Burroughs's engine module. A result here is reported on the Burroughs issue it answers.
- **Oracle: stock Go's output**, from the same source run natively. **Reached:** the peak number of Workers executing
  guest code at once, above 1, and exactly 1 under a one-Worker neuter with the output unchanged.
- **The Go port that builds the guests is private.** Its remote, branches and paths are never named here. A guest
  module is copied from Burroughs's tree, where it is already published, and its PROVENANCE names the Burroughs path,
  the Burroughs commit and the sha256.
- **Versioning:** 0.x. Never 1.0.0 until Scott says so.
- **Project status lives on GitHub**, in Burroughs's issues while this has no tracker of its own. No status, plan or
  TODO files here.
- **No unpinned tool fetches.** A browser for the headless leg is pinned by version and digest.
