#!/usr/bin/env node
// Copyright 2026 Scott Friedman. SPDX-License-Identifier: Apache-2.0

// Runs a guest in headless Chrome: a local server gives the repository's files with the cross-origin-isolation
// headers a SharedArrayBuffer needs, Chrome loads src/browser/index.html, and the page posts its result back here.
//
//   node scripts/chrome.js [--serial] guest.wasm [guest args...]
//
// --serial is the reached count's neuter (src/agentcore.js), as in src/node/host.js.
//
// The guest's stdout and stderr are printed as the page collected them, then the host's line on stderr, and the exit
// code is the guest's. CHROME names the browser binary; the default is macOS's installed Google Chrome, whose version
// is printed with the result, since this leg does not pin one.

import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { join, normalize, relative, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };

const argv = process.argv.slice(2);
const serial = argv[0] === '--serial';
if (serial) argv.shift();
const [guest, ...args] = argv;
if (!guest) {
  process.stderr.write('usage: chrome.js [--serial] guest.wasm [args...]\n');
  process.exit(2);
}
const guestPath = relative(root, normalize(join(process.cwd(), guest)));
if (guestPath.startsWith('..')) {
  process.stderr.write(`chrome.js: ${guest} is outside the repository, which is all the server gives\n`);
  process.exit(2);
}

let resolveResult;
const result = new Promise((r) => (resolveResult = r));
const server = createServer(async (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST' && req.url === '/result') {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.end('ok');
    resolveResult(JSON.parse(body));
    return;
  }
  const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (relative(root, path).startsWith('..')) {
    res.statusCode = 403;
    res.end();
    return;
  }
  try {
    const b = await readFile(path);
    res.setHeader('Content-Type', types[extname(path)] ?? 'application/octet-stream');
    res.end(b);
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const q = new URLSearchParams({ guest: `/${guestPath}`, report: '/result' });
for (const a of args) q.append('arg', a);
if (serial) q.set('serial', '1');

const profile = await mkdtemp(join(tmpdir(), 'gothreads-chrome-'));
const version = execFileSync(chrome, ['--version'], { encoding: 'utf8' }).trim();
const browser = spawn(chrome, [
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  `--user-data-dir=${profile}`,
  `${base}/src/browser/index.html?${q}`,
], { stdio: 'ignore' });

const bound = Number(process.env.GOTHREADS_BOUND_MS ?? 120_000);
const timer = setTimeout(() => resolveResult({ code: -1, why: `no result within ${bound} ms`, stdout: '', stderr: '', started: 0, peak: 0 }), bound);
const r = await result;
clearTimeout(timer);
browser.kill();
server.close();
await new Promise((ok) => browser.once('exit', ok));
await rm(profile, { recursive: true, force: true });

process.stdout.write(r.stdout);
process.stderr.write(r.stderr);
process.stderr.write(`gothreads: ${r.started} agent(s) started; at most ${r.peak} executing guest code at once${serial ? ' (serial)' : ''}${r.why ? `; ${r.why}` : ''} (${version}, headless)\n`);
process.exit(r.code < 0 ? 1 : r.code);
