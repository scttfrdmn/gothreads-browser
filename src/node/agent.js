// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// One agent in Node: a Worker running src/agentcore.js. A spawn posts to the supervisor, which starts the Worker, so
// the spawning M goes on at once and its own event loop never has to turn. Its writes go straight to the process's
// file descriptor, synchronously.

import { parentPort, workerData } from 'node:worker_threads';
import { writeSync } from 'node:fs';
import { runAgent } from '../agentcore.js';

runAgent({
  ...workerData,
  post: (m) => parentPort.postMessage(m),
  write: (fd, b) => {
    for (let o = 0; o < b.length; ) o += writeSync(fd, b, o, b.length - o);
  },
});
