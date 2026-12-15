import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { createApp } from '../dist/server/app.js';
import { createLogger } from '../dist/server/logger.js';
import { publishProject } from '../dist/tools/lib/publish.js';

// Synthetic fixtures live only in an isolated temporary data directory.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fennec-webgl-'));
let browser;
let server;
try {
  const web = path.join(root, 'web');
  await fs.mkdir(web);
  await fs.writeFile(path.join(web, 'index.html'), '<!doctype html><title>WebGL hosting check</title>');
  const wasm = Buffer.from([0,97,115,109,1,0,0,0]);
  await fs.writeFile(path.join(web, 'test.wasm.gz'), gzipSync(wasm));
  await fs.writeFile(path.join(web, 'test.wasm.br'), brotliCompressSync(wasm));
  await fs.writeFile(path.join(web, 'worker.js'), 'onmessage = ({data}) => { Atomics.store(new Int32Array(data), 0, 42); postMessage(42); };');
  const manifestPath = path.join(root, 'manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify({ slug: 'runtime-check', title: 'Runtime check', summary: 'Temporary fixture', categories: ['web'], web: { directory: './web', crossOriginIsolation: true } }));
  const dataDir = path.join(root, 'data');
  await publishProject({ dataDir, publicBaseUrl: null, logLevel: 'error' }, { manifestPath });
  const { app } = createApp({ config: { dataDir, publicBaseUrl: null, logLevel: 'error', host: '127.0.0.1', port: 0, webDistDir: path.resolve('dist/web') }, logger: createLogger('error') });
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/play/runtime-check/`);
  const result = await page.evaluate(async () => {
    const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    for (const file of ['test.wasm.gz', 'test.wasm.br']) await WebAssembly.instantiateStreaming(fetch(file));
    const shared = new SharedArrayBuffer(4);
    const worker = new Worker('./worker.js');
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Worker timeout')), 5000);
        worker.onmessage = () => { clearTimeout(timeout); resolve(); };
        worker.onerror = error => { clearTimeout(timeout); reject(new Error(error.message)); };
        worker.postMessage(shared);
      });
      return { isolated: crossOriginIsolated, webgl: !!gl, workerValue: Atomics.load(new Int32Array(shared), 0) };
    } finally { worker.terminate(); }
  });
  assert.deepEqual(result, { isolated: true, webgl: true, workerValue: 42 });
  console.log('PASS Edge runtime: WebGL, gzip/br Wasm streaming, crossOriginIsolated, SharedArrayBuffer Worker');
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await fs.rm(root, { recursive: true, force: true });
}
