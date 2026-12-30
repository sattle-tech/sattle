import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterEach, test } from 'node:test';

import worker, { forwarded, sendable, verified } from './worker.mjs';

const SECRET = `whsec_${Buffer.from('a test signing secret').toString('base64')}`;
const env = {
  FORWARD_FROM: 'contact@sattle.tech',
  FORWARD_TO: 'me@example.com',
  RESEND_API_KEY: 're_test',
  RESEND_WEBHOOK_SECRET: SECRET,
};
const email = {
  id: 'e1', from: 'asha@example.com', to: ['contact@sattle.tech'], subject: 'Hello', html: '<p>Hi</p>', text: 'Hi',
  headers: { from: 'Asha Rao <asha@example.com>' }, reply_to: [], message_id: '<m1@example.com>', attachments: [],
  authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
};
const event = (data = {}) => ({ type: 'email.received', data: { email_id: 'e1', from: email.from, to: email.to, ...data } });

function signed(payload, { secret = SECRET, at = Date.now() } = {}) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(at / 1000));
  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  const signature = createHmac('sha256', key).update(`msg_1.${timestamp}.${body}`).digest('base64');
  return new Request('https://w.example/', {
    method: 'POST', body,
    headers: { 'svix-id': 'msg_1', 'svix-timestamp': timestamp, 'svix-signature': `v1,bm90IGl0 v1,${signature}` },
  });
}

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
/** Resend's API, standing in. Returns the calls made to it. */
function api({ received = email, attachments = [], send = [200, { id: 's1' }] } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body && JSON.parse(init.body) });
    if (init.method === 'POST') return Response.json(send[1], { status: send[0] });
    return Response.json(String(url).includes('/attachments') ? { data: attachments, has_more: false } : received);
  };
  return calls;
}

test('an email is forwarded with its sender, body and thread', async () => {
  const calls = api();
  const res = await worker.fetch(signed(event()), env);
  assert.equal(res.status, 200);
  const send = calls.at(-1);
  assert.equal(send.url, 'https://api.resend.com/emails');
  assert.equal(send.init.headers['idempotency-key'], 'forward/e1');
  assert.deepEqual(send.body, {
    from: '"Asha Rao (asha@example.com)" <contact@sattle.tech>', to: ['me@example.com'], reply_to: ['asha@example.com'],
    subject: 'Hello', html: '<p>Hi</p>', text: 'Hi', headers: { References: '<m1@example.com>' },
  });
});

test('attachments go along, inline ones by their content id', async () => {
  const files = [
    { id: 'a', filename: 'bill.pdf', content_type: 'application/pdf', content_id: null, download_url: 'https://cdn/a' },
    { id: 'b', filename: 'logo.png', content_type: 'image/png', content_id: '<img1>', download_url: 'https://cdn/b' },
  ];
  const calls = api({ received: { ...email, attachments: files }, attachments: files });
  await worker.fetch(signed(event()), env);
  assert.deepEqual(calls.at(-1).body.attachments, [
    { filename: 'bill.pdf', path: 'https://cdn/a', content_type: 'application/pdf' },
    { filename: 'logo.png', path: 'https://cdn/b', content_type: 'image/png', content_id: 'img1' },
  ]);
});

test('an unsigned, altered, wrongly signed or old call does nothing', async () => {
  const calls = api();
  const altered = signed(event());
  const cases = [
    new Request('https://w.example/', { method: 'POST', body: JSON.stringify(event()) }),
    new Request('https://w.example/', { method: 'POST', headers: altered.headers, body: JSON.stringify(event({ email_id: 'e2' })) }),
    signed(event(), { secret: `whsec_${btoa('another secret')}` }),
    signed(event(), { at: Date.now() - 10 * 60_000 }),
  ];
  for (const request of cases) assert.equal((await worker.fetch(request, env)).status, 401);
  assert.equal(calls.length, 0);
  assert.equal(await verified(new Headers(), '', undefined), false);
});

test('other addresses and other events are left alone', async () => {
  const calls = api();
  await worker.fetch(signed(event({ to: ['hello@sattle.tech'] })), env);
  await worker.fetch(signed({ type: 'email.delivered', data: { email_id: 'e1', to: ['contact@sattle.tech'] } }), env);
  assert.equal(calls.length, 0);
  await worker.fetch(signed(event({ to: ['someone@else.com'], received_for: ['Contact@Sattle.tech'] })), env);
  assert.equal(calls.length, 2);
});

test('a failure asks Resend to call again, and one already sent does not', async () => {
  api({ send: [429, { name: 'rate_limit_exceeded', message: 'Slow down' }] });
  assert.equal((await worker.fetch(signed(event()), env)).status, 500);
  api({ send: [409, { name: 'concurrent_idempotent_requests' }] });
  assert.equal((await worker.fetch(signed(event()), env)).status, 500);
  api({ send: [409, { name: 'invalid_idempotent_request' }] });
  assert.equal((await worker.fetch(signed(event()), env)).status, 200);
});

test("the Gmail account's own auto-reply doesn't go round", async () => {
  const calls = api({ received: { ...email, from: 'me@example.com', headers: { 'auto-submitted': 'auto-replied' } } });
  await worker.fetch(signed(event()), env);
  assert.equal(calls.some((c) => c.init.method === 'POST'), false);
});

test('odd emails still make one that can be sent', () => {
  const bare = forwarded({ from: 'a@b.c', subject: '', html: null, text: null, headers: {}, authentication: { dmarc: 'pass' } }, [], env);
  assert.deepEqual(bare, { from: '"a@b.c" <contact@sattle.tech>', to: ['me@example.com'], reply_to: ['a@b.c'], subject: '(no subject)', text: '(empty message)' });
  const forged = forwarded({ ...email, reply_to: ['r@b.c'], headers: { from: '"Bad\r\nBcc: x" <asha@example.com>' }, authentication: { dmarc: 'fail' } }, [], env);
  assert.equal(forged.subject, '[Sender not verified] Hello');
  assert.deepEqual(forged.reply_to, ['r@b.c']);
  assert.doesNotMatch(forged.from, /[\r\n]/);
});

test('a sender is only left unmarked when DMARC passed', () => {
  const subject = (authentication) => forwarded({ ...email, authentication }, [], env).subject;
  assert.equal(subject({ spf: 'gray', dkim: 'gray', dmarc: 'pass' }), 'Hello');
  // Gray: two From addresses, or a domain with no DMARC record. Null: received before Resend checked.
  for (const dmarc of ['fail', 'gray', 'processing_failed', 'unknown']) assert.equal(subject({ dmarc }), '[Sender not verified] Hello');
  assert.equal(subject(null), '[Sender not verified] Hello');
});

test('a subject and reply address Resend would refuse are put right', () => {
  const of = (extra) => forwarded({ ...email, ...extra }, [], env);
  assert.equal(of({ subject: 'Hello\r\n\tthere\n' }).subject, 'Hello there');
  assert.deepEqual(of({ reply_to: ['not-an-address'] }).reply_to, ['asha@example.com']);
  assert.deepEqual(of({ reply_to: ['Help <help@example.com>', 'nobody', 'two@example.com'] }).reply_to, ['help@example.com', 'two@example.com']);
});

test('files Resend won’t send are left out and named, and the rest go along', async () => {
  const files = [
    { id: 'a', filename: 'bill.pdf', content_type: 'application/pdf', size: 10, download_url: 'https://cdn/a' },
    { id: 'b', filename: '<b>.JS', content_type: 'text/javascript', size: 10, download_url: 'https://cdn/b' },
    { id: 'c', filename: 'clip.mp4', content_type: 'video/mp4', size: 32 * 1024 * 1024, download_url: 'https://cdn/c' },
  ];
  assert.deepEqual(sendable(files), { files: [files[0]], left: ['<b>.JS', 'clip.mp4'] });
  const calls = api({ received: { ...email, attachments: files }, attachments: files });
  assert.equal((await worker.fetch(signed(event()), env)).status, 200);
  const { body } = calls.at(-1);
  assert.deepEqual(body.attachments.map((a) => a.filename), ['bill.pdf']);
  assert.equal(body.text, 'Not forwarded, but still in Resend: <b>.JS, clip.mp4\n\nHi');
  assert.equal(body.html, '<p>Not forwarded, but still in Resend: &lt;b&gt;.JS, clip.mp4</p><p>Hi</p>');
});

test('an email refused for its files goes without them', async () => {
  const files = [{ id: 'a', filename: 'odd.zip', content_type: 'application/zip', size: 10, content_id: `<${'x'.repeat(200)}>`, download_url: 'https://cdn/a' }];
  const posts = [];
  api({ received: { ...email, attachments: files }, attachments: files });
  const answer = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method !== 'POST') return answer(url, init);
    posts.push({ key: init.headers['idempotency-key'], body: JSON.parse(init.body) });
    return posts.length === 1 ? Response.json({ name: 'invalid_attachment' }, { status: 422 }) : Response.json({ id: 's1' });
  };
  assert.equal((await worker.fetch(signed(event()), env)).status, 200);
  assert.deepEqual(posts.map((p) => p.key), ['forward/e1', 'forward/e1/no-files']);
  assert.equal('content_id' in posts[0].body.attachments[0], false);
  assert.equal(posts[1].body.attachments, undefined);
  assert.match(posts[1].body.text, /^Not forwarded, but still in Resend: odd\.zip\n/);
});
