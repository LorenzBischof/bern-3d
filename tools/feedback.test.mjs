import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import test from 'node:test';
import worker from '../feedback/worker.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SITE = 'https://example.org/bern/', VIEW = 'cam=1.00,2.00,-3.00,4.00,5.00,6.00&date=2026-12-25&time=12:00:00&hold=&weather=none&transit=off';

// Sends the form to a Worker whose Turnstile and GitHub are played here. Returns the answer and the issue opened, if any.
async function send(t, { text = 'A tree stands in the road', view = VIEW, origin = 'https://example.org', human = true, allowed = true, latest = [] } = {}) {
  let issue = null;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url, { method, headers, body }) => {
    const { host, pathname } = new URL(url);
    if (host === 'challenges.cloudflare.com') {
      assert.equal(body.get('secret'), 'turnstile secret');
      return Response.json({ success: human && body.get('response') === 'token' });
    }
    assert.equal(host, 'api.github.com');
    const token = headers.authorization.replace('Bearer ', '');
    if (pathname === '/repos/me/bern/installation' || pathname === '/app/installations/7/access_tokens') {
      const [head, claims, signature] = token.split('.');
      assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature, 'base64url')));
      assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, 'client');
      return Response.json(method === 'POST' ? { token: 'installed' } : { access_tokens_url: 'https://api.github.com/app/installations/7/access_tokens' });
    }
    assert.equal(pathname, '/repos/me/bern/issues');
    assert.equal(token, 'installed');
    if (method === 'GET') return Response.json(latest);
    issue = JSON.parse(body);
    return Response.json({ html_url: 'https://github.com/me/bern/issues/1' }, { status: 201 });
  });
  const form = new FormData();
  for (const [name, value] of Object.entries({ text, view, 'cf-turnstile-response': 'token' })) form.set(name, value);
  const packed = new Response(form), body = await packed.arrayBuffer();
  const response = await worker.fetch(new Request('https://worker.example/', {
    method: 'POST', body, headers: { origin, 'content-type': packed.headers.get('content-type'), 'content-length': body.byteLength },
  }), {
    SITE, REPOSITORY: 'me/bern', GITHUB_CLIENT_ID: 'client', GITHUB_KEY: privateKey.export({ type: 'pkcs1', format: 'pem' }),
    TURNSTILE_SECRET: 'turnstile secret', PER_MINUTE: { limit: async () => ({ success: allowed }) },
  });
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://example.org');
  return { status: response.status, answer: await response.json(), issue };
}

test('feedback becomes an issue with a link to the view', async (t) => {
  const { status, answer, issue } = await send(t);
  assert.equal(status, 201);
  assert.equal(answer.url, 'https://github.com/me/bern/issues/1');
  assert.equal(issue.title, 'Feedback: A tree stands in the road');
  assert.deepEqual(issue.labels, ['feedback']);
  assert.ok(issue.body.startsWith('    A tree stands in the road\n\n['), issue.body);
  assert.ok(issue.body.includes(`[Open the view](${SITE}#${VIEW})`), issue.body);
});

test('the text stays inside its code block', async (t) => {
  const { issue } = await send(t, { text: 'a\r\n\r\n```\r\n@someone‮\u{e0041}\u{e0101}' });
  assert.ok(issue.body.startsWith('    a\n    \n    ```\n    @someone\n\n['), issue.body);
});

test('only what a view link has reaches the issue', async (t) => {
  const { issue } = await send(t, { view: 'cam=1,2,3,4,5,6&note=run+this&weather=run+that&time=12%3A00%3A00' });
  assert.ok(issue.body.includes(`(${SITE}#cam=1,2,3,4,5,6&time=12:00:00)`), issue.body);
});

test('long lines are wrapped, and lose nothing', async (t) => {
  const text = `${'word '.repeat(70)}${'x'.repeat(150)}`;
  const { issue } = await send(t, { text });
  const lines = issue.body.split('\n\n')[0].split('\n').map((line) => line.replace(/^ {4}/, ''));
  assert.equal(lines.join(' '), text);
  assert.ok(lines.slice(0, -1).every((line) => line.length <= 100));
});

test('nothing is opened for what fails a check', async (t) => {
  const now = Date.now(), opened = (hours) => Array(30).fill({ created_at: new Date(now - hours * 3600000).toISOString() });
  for (const [status, sent] of [
    [403, { origin: 'https://elsewhere.example' }],
    [403, { human: false }],
    [429, { allowed: false }],
    [413, { text: 'x'.repeat(30000) }],
    [400, { text: 'x'.repeat(501) }],
    [400, { text: ' ​ㅤ\n' }],
    [400, { view: 'cam=1) [x](https://elsewhere.example' }],
    [503, { latest: opened(23) }],
  ]) {
    const result = await send(t, sent);
    assert.equal(result.status, status, JSON.stringify(sent).slice(0, 80));
    assert.ok(result.answer.error);
    assert.equal(result.issue, null);
  }
  assert.equal((await send(t, { latest: opened(25) })).status, 201);
});
