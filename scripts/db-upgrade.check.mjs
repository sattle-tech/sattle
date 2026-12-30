/**
 * Does the server about to ship work on the database the server has now?
 *
 *   npm run test:upgrade
 *
 * Apps can be told to update. The database can't: it was written by every
 * release there has been, the new server opens it as it is, and its migrations
 * can't be undone. So this makes one the way the real one was made. Past
 * releases are checked out and run in turn on the same files, each writing
 * what people write through its own API. Then the server in this checkout
 * starts on them, and
 *
 *   - everything the last release answered, it answers the same: who's in
 *     which group, every expense and payment, what everyone owes, the history,
 *     the links, and the token each phone is signed in with;
 *   - its schema is the one a new database gets, which it isn't once a
 *     migration that has shipped is edited;
 *   - every release's groups can still be used: spent in, settled, joined;
 *   - started again, it changes nothing.
 *
 * It's done twice: from the newest release, and from the commit before this
 * one too, since a server fix is deployed without a release.
 *
 * CI runs it on main and before every deploy, not on pull requests
 * (.github/workflows/db-upgrade.yml). It takes a clone with its tags. What it can't know is
 * what's in the real database: the data is made up here.
 *
 * Something new that's stored gets a line in `write` and, if /sync doesn't
 * have it, one in `look`. An answer that changed on purpose fails here: leave
 * that part out of `look`.
 */

import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const commitOf = (ref) => git('rev-parse', `${ref}^{commit}`);

/** Releases from before the database was reshaped: 014 on, 022 on, 026 on, and the last with UPI claims, which 032 turns into settlements. */
const OLDER = ['v0.1.5', 'v0.1.12', 'v0.2.0', 'v0.2.9'];
const HEAD = commitOf('HEAD');
/** What's live: the newest release. Not this commit's own tag, which a publish has just given it. */
const NEWEST = git('tag', '--merged', 'HEAD', '--list', 'v[0-9]*.[0-9]*.[0-9]*', '--sort=-v:refname')
  .split('\n')
  .find((tag) => tag && commitOf(tag) !== HEAD);
/** The commit main was at before: this one's parent there, or where a branch left it. */
const PREVIOUS = (() => {
  const base = git('merge-base', 'HEAD', 'origin/main');
  return base === HEAD ? commitOf('HEAD^1') : base;
})();

const work = mkdtempSync(path.join(tmpdir(), 'sattle-upgrade-'));
const running = new Set();

/** A past version of the server, installed the way a deploy installs it. Resolves to its folder. */
async function checkout(ref) {
  const dir = path.join(work, 'code', ref);
  mkdirSync(dir, { recursive: true });
  const run = promisify(execFile);
  await run('sh', ['-c', 'git archive "$1" | tar -x -C "$2"', 'sh', ref, dir], { cwd: repo });
  await run('npm', ['ci', '-w', '@sattle/api', '-w', '@sattle/core', '--include-workspace-root', '--no-audit', '--no-fund', '--prefer-offline'], {
    cwd: dir,
    maxBuffer: 1 << 26,
  });
  return dir;
}

/** What the app of that version keeps a group in. The first ones had only rupees, and no list. */
const currenciesOf = (dir) => {
  const file = path.join(dir, 'packages/core/src/currency.ts');
  const list = existsSync(file) && /SUPPORTED_CURRENCIES = \[([^\]]+)\]/.exec(readFileSync(file, 'utf8'))?.[1];
  return list ? list.match(/[A-Z]{3}/g) : ['INR'];
};

const DATABASES = ['sattle', 'analytics', 'messages', 'feedback'];
const ADMIN = 'an-admin-token-for-the-upgrade-check';

/** Starts the server in `dir` on the databases in `data`. Throws with its log when it doesn't come up. */
async function start(dir, data) {
  mkdirSync(data, { recursive: true });
  const port = await new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: path.join(dir, 'apps/api'),
    // Its settings and no others: nothing here may reach a relay, a wallet or a database that's real.
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1',
      DATABASE_PATH: path.join(data, 'sattle.db'),
      ANALYTICS_DATABASE_PATH: path.join(data, 'analytics.db'),
      MESSAGES_DATABASE_PATH: path.join(data, 'messages.db'),
      FEEDBACK_DATABASE_PATH: path.join(data, 'feedback.db'),
      ADMIN_TOKEN: ADMIN, PAYMENTS: 'sim', SIM_STEP_MS: '1', SIM_SETTLE_MS: '1', LEDGER_RELAYS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  let log = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (text) => (log += text));
  const gone = new Promise((resolve) => child.once('exit', resolve));
  const url = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries++) {
    if (child.exitCode !== null || tries > 300) {
      child.kill('SIGKILL');
      throw new Error(`The server didn’t start:\n${log}`);
    }
    if (await fetch(`${url}/health`).then((r) => r.ok, () => false)) break;
    await new Promise((soon) => setTimeout(soon, 100));
  }

  const ask = async (method, route, token, body) => {
    const res = await fetch(url + route, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID(), 'content-type': 'application/json' }),
      },
      body: method === 'GET' || body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let answer = text;
    try {
      answer = JSON.parse(text);
    } catch {}
    return { status: res.status, answer };
  };
  return {
    ask,
    /** The answer, or an error saying what was refused. */
    async call(method, route, token, body) {
      const { status, answer } = await ask(method, route, token, body);
      if (status >= 400) throw new Error(`${method} ${route} answered ${status}: ${JSON.stringify(answer)}\n${log}`);
      return answer;
    },
    /** Killed, as a restart does it: whatever is only in the write-ahead log stays there. */
    async stop() {
      child.kill('SIGTERM');
      await gone;
      running.delete(child);
    },
  };
}

/**
 * What people do with Sattle, through the API of the release that's running.
 * A route it hasn't got yet is passed over and named in `without`.
 */
async function write(server, version, currencies) {
  const without = [];
  const { call, ask } = server;
  const maybe = async (method, route, token, body) => {
    const { status, answer } = await ask(method, route, token, body);
    if (status < 400) return answer;
    if (status === 404 && answer?.message === 'No such route.') return void without.push(`${method} ${route.replace(/[\w-]{12,}/g, ':id')}`);
    throw new Error(`${version}: ${method} ${route} answered ${status}: ${JSON.stringify(answer)}`);
  };
  const account = async (name) => ({ name, ...(await call('POST', '/accounts', null, { displayName: name })) });
  const asha = await account(`Asha ${version}`);
  const ravi = await account(`Ravi ${version}`);

  // How each is paid.
  await maybe('PUT', '/me/upi', ravi.token, { upiId: 'ravi@okaxis' });
  await maybe('PUT', '/me/upi/group-links', ravi.token, { on: true });
  await maybe('PUT', '/me/receive-address', asha.token, { address: 'asha@example.com' });

  const groups = [];
  // One in each currency, and one where joining has to be approved.
  for (const [currency, asks] of [...currencies.map((c) => [c, false]), ['INR', true]]) {
    const group = await call('POST', '/groups', asha.token, { name: `${currency} ${version}${asks ? ', ask first' : ''}`, currency, memberNames: ['Ravi', 'Meera'] });
    const at = `/groups/${group.id}`;
    const [a, r, m] = group.memberIds;
    const spend = (description, amount, paidByMemberId, splitMode, parts, more) =>
      call('POST', `${at}/expenses`, asha.token, { description, amount, paidByMemberId, splitMode, parts, ...more });
    const all = [a, r, m].map((memberId) => ({ memberId }));

    // Every way to split, one that doesn't divide evenly, one changed and one removed.
    await spend('Equal', 100_001, a, 'equal', all);
    await spend('Parts', 45_000, r, 'shares', [{ memberId: a, weight: 2 }, { memberId: r, weight: 1.5 }]);
    await spend('Amounts', 9_999, m, 'exact', [{ memberId: a, amount: 9_000 }, { memberId: m, amount: 999 }]);
    const edited = await spend('Typo', 500, a, 'equal', all);
    await maybe('PUT', `${at}/expenses/${edited.id}`, asha.token, { description: 'Fixed 🍜', amount: 750, paidByMemberId: r, splitMode: 'equal', parts: all.slice(0, 2) });
    const removed = await spend('Removed', 300, a, 'equal', all);
    await maybe('DELETE', `${at}/expenses/${removed.id}`, asha.token);
    // Paid in another currency, by a release that keeps that; the ones before it keep the amount.
    if (currency === 'INR') await spend('Karak', 243_511, a, 'equal', all, { original: { currency: 'OMR', amount: 10_000, rate: 24_351.1 } });

    // The first releases took only a name here.
    await maybe('PUT', at, asha.token, { name: group.name, simplifyDebts: asks });
    await maybe('POST', `${at}/members`, asha.token, { displayName: 'Dev' });

    // Ravi joins by the group's link. Before v0.1.13 he asked, and was let in; the first releases had other links.
    const link = await call('POST', `${at}/link`, asha.token);
    const seen = await ask('GET', `/join/${link.token}`);
    const as = { token: link.token, appVersion: version, ref: seen.answer?.members?.find((x) => x.name === 'Ravi')?.ref };
    let joined = as.ref && (await maybe('POST', '/join', ravi.token, as));
    if (as.ref && !joined) {
      const request = await maybe('POST', '/join-requests', ravi.token, as);
      joined = request && (await maybe('POST', `/join-requests/${request.id}/approve`, asha.token));
    }
    groups.push({ id: group.id, currency, asha: a, ravi: r, meera: m, asks, joined: Boolean(joined), link: link.token });

    // Settled by hand, in part, and one that was undone; and over Lightning, simulated.
    const owed = async (from, to) => (await call('GET', `${at}/debts`, asha.token)).find((d) => d.fromMemberId === from && d.toMemberId === to);
    const [debt] = await call('GET', `${at}/debts`, asha.token);
    const pay = (d, amount) => ({ fromMemberId: d.fromMemberId, toMemberId: d.toMemberId, amount });
    await call('POST', `${at}/settlements/manual`, asha.token, { ...pay(debt, 101), note: 'Cash' });
    const wrong = await call('POST', `${at}/settlements/manual`, asha.token, pay(debt, 77));
    await maybe('POST', `/settlements/${wrong.id}/undo`, asha.token);
    if (joined && !asks && (currency === 'INR' || currency === 'BTC')) {
      const toAsha = await owed(r, a);
      assert.ok(toAsha, `${version}: Ravi owes Asha in ${group.name}`);
      const { id } = await call('POST', `${at}/settlements`, ravi.token, { ...pay(toAsha, 1_000), rail: 'invoice' });
      for (let i = 0; (await call('GET', `/settlements/${id}`, ravi.token)).status !== 'confirmed'; i++) {
        if (i > 100) throw new Error(`${version}: the simulated payment never went through`);
        await new Promise((soon) => setTimeout(soon, 50));
      }
      if (currency === 'INR') {
        await maybe('POST', `/g/${link.token}/debts/${(await call('GET', `/g/${link.token}`)).debts.find((d) => d.to === asha.name)?.ref}/pay-link`);
        // By UPI the other way about: Asha borrows, and says she's paid it back.
        await spend('Loan', 5_000_000, r, 'exact', [{ memberId: a, amount: 5_000_000 }]);
        await maybe('POST', `${at}/upi-payments`, asha.token, { ...pay({ fromMemberId: a, toMemberId: r }, 2_500), reference: '412345678901' });
        // Until 032 a payer's word waited for a yes. These are still waiting, for the migration to settle.
        const claims = await ask('POST', `${at}/upi-claims`, asha.token, pay({ fromMemberId: a, toMemberId: r }, 3_300));
        if (claims.status >= 400 && claims.status !== 404) throw new Error(`${version}: ${JSON.stringify(claims.answer)}`);
      }
    }

    if (asks) {
      await maybe('PUT', at, asha.token, { name: group.name, approveJoins: true });
      const nina = await account(`Nina ${version}`);
      await maybe('POST', '/join-requests', nina.token, { token: link.token, appVersion: version, displayName: 'Nina' });
    }
  }
  await maybe('PUT', '/me/default-group', asha.token, { groupId: groups[0].id });

  // The databases beside it.
  await maybe('POST', '/me/feedback', asha.token, { kind: 'bug', text: `Seen in ${version}` });
  const { status, answer } = await ask('POST', '/admin/messages', ADMIN, {
    name: version, style: 'banner', title: `Hello from ${version}`, body: 'Hi', dismissible: true, platforms: ['android', 'ios', 'web'], frequency: 'once',
  });
  // 401 from a release before there was an admin's token: it asks for an account's.
  if (status === 404 || status === 401) without.push('POST /admin/messages');
  else if (status >= 400) throw new Error(`${version}: POST /admin/messages answered ${status}: ${JSON.stringify(answer)}`);

  return { version, people: [asha, ravi], groups, without };
}

/** All of it as people see it: each one's app, their groups' pages, and the two pages anyone with a link sees. */
async function look({ call }, written) {
  const seen = {};
  for (const { version, people, groups } of written) {
    for (const { name, token } of people) {
      const { user, groups: theirs, joinRequests, upiProfile, defaultGroupId } = await call('GET', '/sync', token);
      const mine = (seen[name] = { me: await call('GET', '/me', token), user, joinRequests, upiProfile, defaultGroupId, groups: {} });
      mine.wallet = await call('GET', '/me/wallet', token);
      mine.receiveAddress = await call('GET', '/me/receive-address', token);
      mine.feedback = await call('GET', '/me/feedback', token);
      for (const { group, members, expenses, settlements, log, changes, pendingJoins } of theirs) {
        const at = `/groups/${group.id}`;
        mine.groups[group.name] = {
          group, members, expenses, settlements, log, changes, pendingJoins,
          debts: await call('GET', `${at}/debts`, token),
          history: await call('GET', `${at}/history`, token),
          link: await call('GET', `${at}/link`, token),
          backup: await call('GET', `${at}/ledger`, token),
        };
      }
    }
    seen[`Links of ${version}`] = Object.fromEntries(
      await Promise.all(groups.map(async (g) => [`${g.currency}${g.asks ? ', ask first' : ''}`, { page: await call('GET', `/g/${g.link}`), join: await call('GET', `/join/${g.link}`) }]))
    );
  }
  seen.messages = await call('GET', '/admin/messages', ADMIN);
  return seen;
}

/** Everything in `was` is in `is`, the same. What's new beside it is fine. The first differences, by where they are. */
function lost(was, is, at = '', out = []) {
  if (was !== null && typeof was === 'object' && is !== null && typeof is === 'object' && Array.isArray(was) === Array.isArray(is)) {
    if (Array.isArray(was) && was.length !== is.length) out.push(`${at}: ${was.length} of them, now ${is.length}`);
    else for (const key of Object.keys(was)) lost(was[key], is[key], at ? `${at} › ${key}` : key, out);
  } else if (was !== is) out.push(`${at}: ${JSON.stringify(was)}, now ${JSON.stringify(is)}`);
  return out;
}
const same = (was, is, message) => {
  const gone = lost(was, is);
  assert.equal(gone.length, 0, `${message}\n  ${gone.slice(0, 20).join('\n  ')}${gone.length > 20 ? `\n  and ${gone.length - 20} more` : ''}`);
};

/** Each database's tables and indexes as they're defined, and what SQLite finds wrong with it. */
function inspect(data) {
  return Object.fromEntries(
    DATABASES.map((name) => {
      const db = new DatabaseSync(path.join(data, `${name}.db`));
      try {
        const all = (sql) => db.prepare(sql).all().map((row) => ({ ...row }));
        return [name, {
          schema: Object.fromEntries(all("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => [r.name, r.sql])),
          problems: [...all('PRAGMA integrity_check').filter((r) => r.integrity_check !== 'ok'), ...all('PRAGMA foreign_key_check')],
        }];
      } finally {
        db.close();
      }
    })
  );
}

/** What can't be had through a simulated server: a wallet connected, a Nostr key linked. As the server writes them. */
function writeByHand(data, [asha, ravi]) {
  const db = new DatabaseSync(path.join(data, 'sattle.db'));
  try {
    const key = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO wallet_connections (user_id, nwc_uri, wallet_pubkey, methods, alias, connected_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      ravi.user.id, `nostr+walletconnect://${key}?relay=wss%3A%2F%2Frelay.invalid&secret=${key}`, key,
      JSON.stringify(['get_info', 'make_invoice', 'lookup_invoice']), 'Test', new Date().toISOString()
    );
    db.prepare("UPDATE members SET status = 'nwc_linked' WHERE claimed_by_user_id = ?").run(ravi.user.id);
    db.prepare('UPDATE users SET nostr_pubkey = ? WHERE id = ?').run(key, asha.user.id);
  } finally {
    db.close();
  }
}

/** Every group anyone made, used as it would be the day after a deploy. */
async function use({ call, ask }, written) {
  const dana = await call('POST', '/accounts', null, { displayName: 'Dana' });
  for (const { people: [asha], groups } of written) {
    for (const g of groups) {
      const at = `/groups/${g.id}`;
      const read = async (what) => call('GET', `${at}/${what}`, asha.token);
      const [oldest] = await read('expenses');
      const body = { description: 'After', amount: 3_000, paidByMemberId: g.asha, splitMode: 'equal', parts: [{ memberId: g.asha }, { memberId: g.meera }] };
      const { id } = await call('POST', `${at}/expenses`, asha.token, body);
      await call('PUT', `${at}/expenses/${id}`, asha.token, { ...body, amount: 4_000 });
      await call('PUT', `${at}/expenses/${oldest.id}`, asha.token, { ...body, description: 'An old one, changed', amount: 6_000 });
      assert.equal((await read('expenses')).find((e) => e.id === oldest.id)?.amount, 6_000);
      const [debt] = await read('debts');
      const paid = await call('POST', `${at}/settlements/manual`, asha.token, { fromMemberId: debt.fromMemberId, toMemberId: debt.toMemberId, amount: 1 });
      await call('POST', `/settlements/${paid.id}/undo`, asha.token);
      await call('DELETE', `${at}/expenses/${id}`, asha.token);
      // By the link that was sent round before the deploy.
      const joining = await ask('POST', g.asks ? '/join-requests' : '/join', dana.token, { token: g.link, appVersion: 'upgrade', displayName: 'Dana' });
      assert.ok(joining.status < 400, `joining ${g.currency}: ${JSON.stringify(joining.answer)}`);
    }
  }
}

const code = {};
const written = [];
/** The database as the newest release leaves it, and as the commit before this one does after it. */
const from = {};

before(async () => {
  assert.ok(NEWEST, 'No release is tagged before this commit. Fetch the tags: git fetch --tags');
  const refs = [...new Set([...OLDER.filter((tag) => commitOf(tag) !== commitOf(NEWEST)), NEWEST])];
  const previous = PREVIOUS === commitOf(NEWEST) || refs.some((tag) => commitOf(tag) === PREVIOUS) ? null : PREVIOUS;
  await Promise.all([...refs, previous].filter(Boolean).map(async (ref) => (code[ref] = await checkout(ref))));

  const data = path.join(work, 'data');
  for (const ref of [...refs, previous].filter(Boolean)) {
    const server = await start(code[ref], data);
    const last = await write(server, ref === previous ? ref.slice(0, 7) : ref, currenciesOf(code[ref]));
    written.push(last);
    await server.stop();
    if (ref !== NEWEST && ref !== previous) continue;

    writeByHand(data, last.people);
    const again = await start(code[ref], data);
    const seen = await look(again, written);
    await again.stop();
    const copy = path.join(work, `from-${last.version}`);
    cpSync(data, copy, { recursive: true });
    from[ref === NEWEST ? 'newest' : 'previous'] = { version: last.version, data: copy, seen, written: [...written], without: last.without };
  }
}, { timeout: 300_000 });

after(() => {
  for (const child of running) child.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
});

for (const [which, title] of [['newest', 'the newest release'], ['previous', 'the commit before this one']]) {
  test(`the database of ${title} works with this server`, { timeout: 120_000 }, async (t) => {
    const was = from[which];
    if (!was) return t.skip('it’s a release tested already');
    t.diagnostic(`written by ${was.written.map((w) => w.version).join(', ')}`);
    // Each release adds to what's written. One that quietly wrote less would leave this testing less.
    assert.deepEqual(was.without, [], `${was.version} hasn’t got routes this writes through`);
    assert.ok(was.written.slice(1).every((w) => w.groups.every((g) => g.joined)), 'someone never got into a group');

    let server;
    await t.test('it starts, and answers everything the same', async () => {
      server = await start(repo, was.data);
      same(was.seen, await look(server, was.written), 'After the upgrade, this isn’t what it was:');
    });
    if (!server) return;

    await t.test('its schema is a new database’s, with nothing broken in it', async () => {
      const fresh = path.join(work, `fresh-${which}`);
      await (await start(repo, fresh)).stop();
      const upgraded = inspect(was.data);
      const made = inspect(fresh);
      for (const name of DATABASES) {
        assert.deepEqual(upgraded[name].problems, [], `${name}.db is damaged`);
        assert.deepEqual(upgraded[name].schema, made[name].schema, `${name}.db isn’t what a new one is. Was a migration that has shipped changed? Add a new one instead`);
      }
    });

    await t.test('started again, it changes nothing', async () => {
      const seen = await look(server, was.written);
      await server.stop();
      server = await start(repo, was.data);
      assert.deepEqual(await look(server, was.written), seen);
    });

    await t.test('every release’s groups can still be used', async () => {
      await use(server, was.written);
    });
    await server.stop();
  });
}
