/**
 * Mail to contact@sattle.tech, forwarded to a Gmail inbox. Resend receives
 * the mail and calls this Cloudflare Worker for each one (its
 * `email.received` webhook); the Worker reads the whole email back from
 * Resend and sends it on, attachments included.
 *
 * It keeps nothing. A call it can't finish answers 500, and Resend calls
 * again later; the idempotency key keeps a second call from sending twice.
 *
 * Resend receives any file but won't send every kind, and asking again changes
 * nothing. So those, and all of them when it refuses the email as it is, are
 * left out and named at the top of what's sent.
 */

const API = 'https://api.resend.com';
const MAX_AGE_S = 5 * 60;
/** Resend sends 40 MB at most, counted once the files are in Base64, which adds a third. The rest is room for the text. */
const MAX_FILES = 28 * 1024 * 1024;
/** What Resend receives but won't send: resend.com/docs/knowledge-base/what-attachment-types-are-not-supported */
const WONT_SEND = new Set(
  `adp app asp bas bat cer chm cmd com cpl crt csh der exe fxp gadget hlp hta inf ins isp its js jse ksh lib lnk mad maf mag
  mam maq mar mas mat mau mav maw mda mdb mde mdt mdw mdz msc msh msh1 msh2 mshxml msh1xml msh2xml msi msp mst ops pcd pif plg
  prf prg reg scf scr sct shb shs sys ps1 ps1xml ps2 ps2xml psc1 psc2 tmp url vb vbe vbs vps vsmacros vss vst vsw vxd ws wsc wsf
  wsh xnk`.split(/\s+/)
);

const bytes = (s) => new TextEncoder().encode(s);
const lower = (s) => String(s ?? '').toLowerCase();
/** On one line: a stranger's text is going into a header. */
const line = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Whether Resend signed this body (Svix: HMAC-SHA256 of "id.timestamp.body"), and recently. */
export async function verified(headers, body, secret, now = Date.now()) {
  const id = headers.get('svix-id');
  const timestamp = headers.get('svix-timestamp');
  const signatures = headers.get('svix-signature');
  if (!id || !timestamp || !signatures || !secret) return false;
  if (!(Math.abs(now / 1000 - Number(timestamp)) <= MAX_AGE_S)) return false;

  const raw = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const signed = bytes(`${id}.${timestamp}.${body}`);
  for (const part of signatures.split(' ')) {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) continue;
    try {
      const signature = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
      if (await crypto.subtle.verify('HMAC', key, signature, signed)) return true;
    } catch {
      // Not base64: not a signature.
    }
  }
  return false;
}

/** "Asha Rao (asha@example.com)", or the address alone when the name is missing or still encoded. */
function senderName(email) {
  const name = String(email.headers?.from ?? '').replace(/<[^>]*>\s*$/, '').replace(/["\\<>\r\n]/g, '').trim();
  return !name || name.includes('=?') || lower(name) === lower(email.from) ? email.from : `${name} (${email.from})`;
}

/** The addresses a reply can go to, of those the sender asked for: Resend refuses the whole email over one that isn't an address. */
function replyTo(email) {
  const asked = (email.reply_to ?? []).map((r) => line(r).replace(/^.*<([^<>]*)>$/, '$1').trim());
  const good = asked.filter((r) => /^[^\s<>(),;:"@]+@[^\s<>(),;:"@]+\.[^\s<>(),;:"@.]+$/.test(r));
  return good.length ? good : [email.from];
}

/** Which attachments can go along, and the names of those that can't. */
export function sendable(attachments) {
  const files = [];
  const left = [];
  let size = 0;
  for (const a of attachments) {
    const name = line(a.filename) || 'attachment';
    const fits = size + (a.size ?? 0) <= MAX_FILES;
    if (!fits || WONT_SEND.has(lower(name).split('.').at(-1))) left.push(name);
    else {
      size += a.size ?? 0;
      files.push(a);
    }
  }
  return { files, left };
}

/**
 * The email to send for one received. The sender is in the name and reply-to: only our own domain can be in From.
 * `left` names the attachments that aren't going along.
 */
export function forwarded(email, attachments, env, left = []) {
  const subject = line(email.subject) || '(no subject)';
  const note = left.length ? `Not forwarded, but still in Resend: ${left.join(', ')}` : '';
  const references = [email.headers?.references, email.message_id].filter(Boolean).join(' ');
  return {
    from: `"${senderName(email)}" <${env.FORWARD_FROM}>`,
    to: [env.FORWARD_TO],
    reply_to: replyTo(email),
    // Gmail sees our signature, not the sender's, so one that could be forged has to be pointed out here.
    // Not only a "fail": with two From addresses, or a domain that publishes no DMARC record, it's never checked.
    subject: email.authentication?.dmarc === 'pass' ? subject : `[Sender not verified] ${subject}`,
    ...(email.html ? { html: `${note && `<p>${html(note)}</p>`}${email.html}` } : {}),
    ...(email.text || !email.html ? { text: `${note && `${note}\n\n`}${email.text || '(empty message)'}` } : {}),
    // Keeps a reply from Gmail in the sender's own thread.
    ...(references ? { headers: { References: references } } : {}),
    ...(attachments.length
      ? {
          attachments: attachments.map((a) => ({
            filename: line(a.filename) || 'attachment',
            path: a.download_url,
            ...(a.content_type ? { content_type: a.content_type } : {}),
            // Resend takes one shorter than 128 characters. Without it, a picture is attached and not in its place.
            ...(a.content_id && a.content_id.length < 128 ? { content_id: a.content_id.replace(/^<|>$/g, '') } : {}),
          })),
        }
      : {}),
  };
}

async function resend(env, path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

async function must(request) {
  const { ok, status, body } = await request;
  if (!ok) throw new Error(`Resend ${status} ${body.name ?? ''}: ${body.message ?? ''}`);
  return body;
}

async function allAttachments(env, id) {
  const all = [];
  for (let after = ''; ; ) {
    const page = await must(resend(env, `/emails/receiving/${id}/attachments?limit=100${after}`));
    all.push(...page.data);
    if (!page.has_more || page.data.length === 0) return all;
    after = `&after=${page.data.at(-1).id}`;
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('Not found', { status: 404 });
    const body = await request.text();
    if (!(await verified(request.headers, body, env.RESEND_WEBHOOK_SECRET))) {
      return new Response('Bad signature', { status: 401 });
    }

    const { type, data } = JSON.parse(body);
    if (type !== 'email.received') return new Response('Ignored');
    const recipients = [data.to, data.cc, data.bcc, data.received_for].flatMap((list) => list ?? []).map(lower);
    if (!recipients.some((r) => r.includes(lower(env.FORWARD_FROM)))) return new Response('Ignored');

    // Anything but a 2xx makes Resend call again later, so a failure here is retried, not lost.
    try {
      const id = encodeURIComponent(data.email_id);
      const email = await must(resend(env, `/emails/receiving/${id}?html_format=cid`));
      // An out-of-office from the Gmail account would come back here and go round.
      const auto = lower(email.headers?.['auto-submitted']);
      if (lower(email.from) === lower(env.FORWARD_TO) && auto && auto !== 'no') return new Response('Ignored');

      const attachments = email.attachments?.length ? await allAttachments(env, id) : [];
      const send = (key, files, left) =>
        resend(env, '/emails', {
          method: 'POST',
          headers: { 'idempotency-key': key },
          body: JSON.stringify(forwarded(email, files, env, left)),
        });
      const { files, left } = sendable(attachments);
      let sent = await send(`forward/${data.email_id}`, files, left);
      // Refused for what's in it, which it will be every time: the message matters more than its files.
      if (files.length && [400, 413, 422].includes(sent.status)) {
        console.error(`${data.email_id}: Resend ${sent.status} ${sent.body.name ?? ''}: ${sent.body.message ?? ''}, so without its files`);
        sent = await send(`forward/${data.email_id}/no-files`, [], attachments.map((a) => line(a.filename) || 'attachment'));
      }
      // A second call for an email already sent: its attachment links are new, so Resend sees a different request.
      if (sent.status === 409 && sent.body.name === 'invalid_idempotent_request') return new Response('Already forwarded');
      await must(sent);
      console.log(`forwarded ${data.email_id} as ${sent.body.id}`);
      return new Response('Forwarded');
    } catch (e) {
      console.error(`${data.email_id}: ${e.message}`);
      return new Response('Failed', { status: 500 });
    }
  },
};
