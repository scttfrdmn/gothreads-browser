// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// One agent in a browser: a module Worker running src/agentcore.js. Its writes and its spawns are posted to the page,
// which runs no guest code (D1's T-2).

import { runAgent } from '../agentcore.js';

self.onmessage = ({ data }) => {
  runAgent({
    ...data,
    post: (m) => self.postMessage(m),
    write: (fd, b) => self.postMessage({ type: 'write', fd, bytes: b }, [b.buffer]),
  });
};
