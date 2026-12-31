// downloadResult: retries Node fetch on dropped connections and 5xx, falls back to curl, and stops on a 4xx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { downloadResult } from '../lib/higgsfield.mjs';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const HAS_CURL = !spawnSync('curl', ['--version']).error;

// Serves PNG bytes, but the first `drops` requests have their connection cut (as the CDN's ECONNRESET does).
async function flaky({ drops = 0, status = 200 } = {}) {
  let n = 0;
  const server = http.createServer((req, res) => {
    n++;
    if (n <= drops) { req.socket.destroy(); return; }
    res.writeHead(status, { 'content-type': status === 200 ? 'image/png' : 'text/plain' });
    res.end(status === 200 ? PNG : 'nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/out.png`, count: () => n,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

test('a dropped connection is retried and the file comes back with its type', async (t) => {
  const s = await flaky({ drops: 2 }); t.after(s.close);
  const got = await downloadResult(s.url, { delayMs: 1 });
  assert.deepEqual(got.buf, PNG);
  assert.equal(got.type, 'image/png');
  assert.equal(s.count(), 3);
});

test('when every fetch is dropped, curl fetches the file', { skip: !HAS_CURL && 'curl not installed' }, async (t) => {
  const s = await flaky({ drops: 3 }); t.after(s.close);
  const got = await downloadResult(s.url, { tries: 3, delayMs: 1 });
  assert.deepEqual(got.buf, PNG);
  assert.equal(got.type, 'image/png');
  assert.equal(s.count(), 4);
});

test('a 404 is final: no retry, no curl', async (t) => {
  const s = await flaky({ status: 404 }); t.after(s.close);
  await assert.rejects(downloadResult(s.url, { delayMs: 1 }), /download HTTP 404/);
  assert.equal(s.count(), 1);
});

test('when fetch and curl both fail the error names both', async (t) => {
  const s = await flaky({ drops: 99 }); t.after(s.close);
  process.env.CURL_BIN = 'oe-no-such-curl';
  t.after(() => { delete process.env.CURL_BIN; });
  await assert.rejects(downloadResult(s.url, { tries: 2, delayMs: 1 }), /after 2 tries .*curl: oe-no-such-curl not installed/);
});
