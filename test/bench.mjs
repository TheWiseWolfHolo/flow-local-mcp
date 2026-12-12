// Run with npm run bench. Only loopback HTML, never a Google account or a remote model.
// The two UI arms use the same persisted test profile, bindings and controller. The cold
// arm releases the browser after every call; we exclude teardown time in both arms.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import { createController } from '../src/controller.mjs';
import { createBrowserAdapter } from '../src/browser.mjs';

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const round = ms => Number(ms.toFixed(4));
  return {
    n: sorted.length,
    p50Ms: round(sorted[Math.ceil(sorted.length * 0.5) - 1]),
    p95Ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    meanMs: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
  };
}
async function measure(n, fn, teardown) {
  const elapsed = [];
  for (let i = 0; i < n; i++) {
    const start = performance.now();
    await fn(i);
    elapsed.push(performance.now() - start);
    await teardown?.();
  }
  return stats(elapsed);
}
const spec = { kind: 'image', model: 'Nano Banana 3', prompt: 'synthetic-fixture-prompt' };
const bindings = {
  kind: { image: '#mode' }, prompt: '#text', model: '#model', submit: '#send',
  credits: '#cost', outputCount: '#count', gallery: '#gallery', galleryReady:'#gallery[data-results-ready=true]', cards: 'article', cardPrompt: 'span',
};
// One baseline card in both arms. Each click replaces it with one uniquely correlated result.
// There is deliberately no network delay, model inference, real quote, file transfer, or timer.
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
  <span id="mode">Image</span><span id="model">Nano Banana 3</span>
  <span id="cost">0 credits</span><span id="count">x1</span>
  <textarea id="text"></textarea><button id="send">Submit</button>
  <section id="gallery" data-results-ready="true"><article data-id="old" data-state="completed"><span>old</span></article></section>
  <script>
    const input = document.getElementById('text');
    document.getElementById('send').onclick = () => {
      const card = document.createElement('article');
      card.dataset.id = input.value;
      card.dataset.state = 'completed';
      const label = document.createElement('span');
      label.textContent = input.value;
      card.append(label);
      document.getElementById('gallery').replaceChildren(card);
      input.value = '';
    };
  </script></html>`;

const executablePath = process.env.FLOW_TEST_CHROMIUM || chromium.executablePath();
const root = await realpath(await mkdtemp(join(tmpdir(), 'flow-bench-')));
const server = createServer((req, res) => {
  if (req.url !== '/project/fixture') { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  res.end(html);
});
const report = {
  runtime: { node: process.version, os: process.platform, arch: process.arch },
  scope: 'Local SQLite and optional loopback Chromium only. No Google, no generation, no API or model calls.',
};
let c;
try {
  const stateDir = join(root, 'state');
  await mkdir(stateDir);
  const config = {
    stateDir, profileDir: join(stateDir, 'browser'), inputDir: join(root, 'in'), outputDir: join(root, 'out'),
    targetUrl: 'http://127.0.0.1:1/project/fixture', bindings, executablePath, testMode: true,
    liveUiEnabled: true, allowedKinds: ['image'], browserIdleSeconds: 180, timeoutMs: 6000,
    policy: { mode: 'trusted-client', perJobCredits: 0, rolling24hCredits: 0, rolling24hJobs: 100, approvalMinutes: 5 },
  };
  c = createController(config, () => { throw new Error('Local benchmark unexpectedly requested a browser.'); });
  const original = { requestId: 'bench-repeated', spec };
  const { jobId } = await c.plan(original);
  report.ledger = {
    freshPlan: await measure(300, i => c.plan({ requestId: 'bench-new-' + i, spec })),
    repeatedPlan: await measure(500, async () => assert.equal((await c.plan(original)).reused, true)),
    status: await measure(1000, async () => assert.equal((await c.status(jobId)).state, 'planned')),
  };
  await c.close();
  if (!existsSync(executablePath)) {
    if (process.env.FLOW_TEST_CHROMIUM) throw new Error('FLOW_TEST_CHROMIUM is not installed.');
    report.browser = { skipped: true, reason: 'Install Playwright Chromium or set FLOW_TEST_CHROMIUM.' };
  } else {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    config.targetUrl = 'http://127.0.0.1:' + server.address().port + '/project/fixture';
    let launches = 0;
    c = createController(config, options => { launches++; return createBrowserAdapter(options); });
    let calls = 0;
    const cycle = async () => {
      const id = 'bench-ui-' + (++calls);
      const planned = await c.plan({ requestId: id, spec: { ...spec, prompt: id } });
      const submitted = await c.submit({ jobId: planned.jobId });
      assert.equal(submitted.state, 'submitted');
      const completed = await c.status(planned.jobId, { refresh: true });
      assert.equal(completed.state, 'completed');
      assert.equal(completed.cardId, id);
    };
    // A warm-up for each arm removes one-time dynamic import and first profile creation.
    await cycle();
    await c.releaseBrowser();
    const n = 20;
    const before = launches;
    const freshBrowser = await measure(n, cycle, () => c.releaseBrowser());
    assert.equal(launches - before, n);
    await cycle();
    const start = launches;
    const reusedPage = await measure(n, cycle);
    assert.equal(launches, start);
    report.browser = {
      executable: basename(executablePath),
      scope: 'plan + submit + correlated refresh on a synthetic one-card gallery. Excludes shutdown, imports and first profile creation.',
      freshBrowser, reusedPage,
      medianSpeedup: Number((freshBrowser.p50Ms / reusedPage.p50Ms).toFixed(2)),
      measuredCycles: n * 2, warmupCycles: 2,
    };
  }
} finally {
  try { await c?.close(); }
  finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
console.log(JSON.stringify(report, null, 2));
