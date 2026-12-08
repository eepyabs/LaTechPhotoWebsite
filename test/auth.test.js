const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Full-cost scrypt would make the suite crawl; the stored format carries its
// own cost, so cheap N only speeds hashing without changing behavior.
const fastScrypt = { N: 1 << 10, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 };
const pw = 'correct horse battery staple';

function makeAuth(t, options = {}) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const open = opts => require('../auth-store').openAuth({ dataDir, scrypt: fastScrypt, ...opts });
    const auth = open(options);
    t.after(() => auth.close());
    return { auth, open, dataDir };
}

test('logins and passwords are validated before anything is stored', t => {
    const { auth } = makeAuth(t);
    const user = auth.createUser({ login: '  CasOn.Smith  ', password: pw });
    assert.equal(user.login, 'cason.smith');
    assert.equal(user.role, 'member');
    assert.equal(user.status, 'active');
    assert.throws(() => auth.createUser({ login: 'cason.smith', password: pw }), /Login already exists/);
    assert.throws(() => auth.createUser({ login: 'a!', password: pw }), /3 to 32 characters/);
    assert.throws(() => auth.createUser({ login: 'dave', password: 'shortie' }), /10 to 256 characters/);
    assert.throws(() => auth.createUser({ login: 'dave', password: pw, role: 'owner' }), /Role must be/);
});

test('authenticate accepts the right password, hides unknown accounts, throttles the fifth failure', t => {
    const { auth } = makeAuth(t);
    auth.createUser({ login: 'admin', password: pw, role: 'admin' });
    assert.equal(auth.authenticate({ login: 'ADMIN', password: pw, ip: '1.2.3.4' }).ok, true);
    assert.equal(auth.authenticate({ login: 'admin', password: 'wrong password', ip: '1.2.3.4' }).reason, 'bad_login');
    assert.equal(auth.authenticate({ login: 'ghost', password: pw, ip: '5.6.7.8' }).reason, 'bad_login');
    for (let i = 0; i < 4; i++) assert.equal(auth.authenticate({ login: 'admin', password: 'wrong password', ip: '1.2.3.4' }).reason, 'bad_login');
    const throttled = auth.authenticate({ login: 'admin', password: pw, ip: '1.2.3.4' });
    assert.equal(throttled.reason, 'throttled');
    assert.ok(throttled.retryAfterMs > 0 && throttled.retryAfterMs <= 15 * 60 * 1000);
    assert.equal(auth.authenticate({ login: 'admin', password: pw, ip: '9.9.9.9' }).ok, true, 'throttle follows login+ip, not the account');
});

test('whole-IP budget limits guessing spread across many usernames', t => {
    const { auth } = makeAuth(t);
    // Spread failures over distinct logins so the per-login limit never trips.
    for (let i = 0; i < 30; i++) {
        const r = auth.authenticate({ login: `attacker${i}`, password: 'wrong password', ip: '5.5.5.5' });
        assert.equal(r.reason, 'bad_login', `attempt ${i} should still be bad_login, got ${r.reason}`);
    }
    // The 31st try from that IP is refused even for a brand-new login.
    assert.equal(auth.authenticate({ login: 'brandnewlogin', password: 'wrong password', ip: '5.5.5.5' }).reason, 'throttled');
    // Other IPs keep their own budget.
    assert.equal(auth.authenticate({ login: 'brandnewlogin', password: 'wrong password', ip: '5.5.5.6' }).reason, 'bad_login');
});

test('sessions authenticate, slide, and die on logout, disable, password reset, and delete', t => {
    const { auth } = makeAuth(t);
    const admin = auth.createUser({ login: 'admin', password: pw, role: 'admin' });
    auth.createUser({ login: 'backup', password: pw, role: 'admin' });
    const member = auth.createUser({ login: 'member', password: pw });
    let token = auth.createSession(admin.id);
    assert.equal(auth.validateSession(token).user.login, 'admin');
    assert.equal(auth.validateSession(token + 'x'), null);
    auth.destroySession(token);
    assert.equal(auth.validateSession(token), null);
    token = auth.createSession(admin.id);
    auth.setStatus(admin.id, 'disabled', member.id);
    assert.equal(auth.validateSession(token), null, 'disabling must kill live sessions');
    assert.equal(auth.authenticate({ login: 'admin', password: pw, ip: 'x' }).reason, 'disabled');
    auth.setStatus(admin.id, 'active');
    token = auth.createSession(admin.id);
    auth.setPassword(admin.id, pw + '2');
    assert.equal(auth.validateSession(token), null, 'password changes must kill live sessions');
    token = auth.createSession(member.id);
    auth.deleteUser(member.id, admin.id);
    assert.equal(auth.validateSession(token), null, 'deletion must cascade sessions');
});

test('cost upgrades apply silently on next successful login', t => {
    const { open, dataDir } = makeAuth(t);
    const old = open();
    old.createUser({ login: 'admin', password: pw, role: 'admin' });
    old.close();
    const next = open({ scrypt: { ...fastScrypt, N: 1 << 11 } });
    t.after(() => next.close());
    assert.equal(next.authenticate({ login: 'admin', password: pw, ip: 'x' }).ok, true);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(dataDir, 'auth.sqlite'), { readOnly: true });
    const stored = db.prepare('SELECT password_hash FROM users WHERE login = ?').get('admin').password_hash;
    db.close();
    assert.match(stored, /^scrypt\$2048\$/, 'stored hash must be rewritten at the new cost');
});

test('admin lockout guards: last admin stays in charge, nobody edits themselves away', t => {
    const { auth } = makeAuth(t);
    const solo = auth.createUser({ login: 'solo', password: pw, role: 'admin' });
    assert.throws(() => auth.setRole(solo.id, 'member', solo.id), /last active admin/);
    assert.throws(() => auth.setStatus(solo.id, 'disabled', 'other'), /last active admin/);
    assert.throws(() => auth.deleteUser(solo.id, 'other'), /last active admin/);
    const second = auth.createUser({ login: 'second', password: pw, role: 'admin' });
    assert.doesNotThrow(() => auth.setStatus(solo.id, 'disabled', second.id));
    assert.throws(() => auth.setStatus(second.id, 'retired', 'n/a'), /Status must be/);
    auth.setStatus(solo.id, 'active', second.id);
    assert.throws(() => auth.deleteUser(second.id, second.id), /your own account/);
    assert.doesNotThrow(() => auth.setRole(second.id, 'member', second.id));
    assert.equal(auth.listUsers().find(u => u.login === 'second').role, 'member');
});

async function makeServer(t, { allowInsecureSignup = true, trustProxy } = {}) {
    const { auth, dataDir, open } = makeAuth(t);
    const galleryStub = { list: () => [], hasAsset: () => false, imagesDir: t.dir ?? os.tmpdir() };
    const app = require('../index').createApp(galleryStub, auth, undefined, { allowInsecureSignup });
    if (trustProxy !== undefined) app.set('trust proxy', trustProxy);
    const server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const cookies = new Map();
    async function call(url, opts = {}) {
        const headers = { 'x-requested-with': 'fetch', ...opts.headers };
        if (opts.body !== undefined || opts.raw !== undefined) headers['content-type'] = 'application/json';
        const body = opts.raw !== undefined ? opts.raw : opts.body === undefined ? undefined : JSON.stringify(opts.body);
        const cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
        if (cookie) headers.cookie = cookie;
        const response = await fetch(base + url, { method: opts.method, headers, body, redirect: 'manual' });
        const setCookie = response.headers.getSetCookie?.() ?? [];
        for (const entry of setCookie) {
            const [pair] = entry.split(';');
            const [name, value] = pair.split('=');
            if (value === '') cookies.delete(name.trim()); else cookies.set(name.trim(), value);
        }
        let json = null;
        try { json = await response.clone().json(); } catch { /* not JSON */ }
        return { status: response.status, headers: response.headers, json };
    }
    return { auth, call, cookies, dataDir, open };
}

test('the CLI bootstraps an admin over piped stdin and refuses to create a second one', t => {
    const { execFileSync } = require('node:child_process');
    const root = path.join(__dirname, '..');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-cli-test-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const env = { ...process.env, GALLERY_DATA_DIR: dataDir };
    const out = execFileSync(process.execPath, ['auth-cli.js', 'create-admin'], {
        cwd: root, env, input: 'boss\na solid pass 123\na solid pass 123\n', encoding: 'utf8',
    });
    assert.match(out, /Created admin boss/);
    const auth = require('../auth-store').openAuth({ dataDir });
    t.after(() => auth.close());
    assert.deepEqual(auth.listUsers().map(u => [u.login, u.role]), [['boss', 'admin']]);
    const dup = require('node:child_process').spawnSync(process.execPath, ['auth-cli.js', 'create-admin'], {
        cwd: root, env, input: 'second\nanother solid pass\nanother solid pass\n', encoding: 'utf8',
    });
    assert.equal(dup.status, 1);
    assert.match(dup.stderr, /active admin already exists/);
    assert.equal(auth.listUsers().length, 1);
});

test('the CLI resets a password and logs that account out', t => {
    const { execFileSync } = require('node:child_process');
    const root = path.join(__dirname, '..');
    const { auth, dataDir } = makeAuth(t);
    const admin = auth.createUser({ login: 'admin', password: pw, role: 'admin' });
    const token = auth.createSession(admin.id);
    execFileSync(process.execPath, ['auth-cli.js', 'reset-password', 'admin'], {
        cwd: root, env: { ...process.env, GALLERY_DATA_DIR: dataDir },
        input: 'brand new pass 99\nbrand new pass 99\n', encoding: 'utf8',
    });
    assert.equal(auth.validateSession(token), null);
    assert.equal(auth.authenticate({ login: 'admin', password: 'brand new pass 99', ip: 'x' }).ok, true);
});

test('HTTP: locked down until login, admin-only after, sign-out revokes', async t => {
    const { auth, call, cookies } = await makeServer(t);
    const admin = auth.createUser({ login: 'admin', password: pw, role: 'admin' });
    const anonymous = await call('/api/auth/me');
    assert.deepEqual(anonymous.json, { error: 'authentication_required' });
    assert.equal(anonymous.headers.get('cache-control'), 'no-store');
    assert.equal((await call('/api/admin/users')).status, 401);
    assert.equal((await call('/api/auth/login', { method: 'POST', body: { login: 'admin', password: pw }, headers: { 'x-requested-with': 'form' } })).status, 403);
    assert.deepEqual((await call('/api/auth/login', { method: 'POST', body: { login: 'admin', password: 'nope nope nope' } })).json, { error: 'bad_login' });
    const bad = await call('/api/auth/login', { method: 'POST', raw: '{oops' });
    assert.deepEqual(bad.json, { error: 'invalid_json' });
    assert.equal(bad.status, 400);
    assert.equal((await call('/api/auth/login', { method: 'POST', body: { login: 'admin', password: pw } })).status, 200);
    const login = await call('/api/auth/login', { method: 'POST', body: { login: 'admin', password: pw } });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.login, 'admin');
    assert.ok(cookies.get('lp_session'), 'session cookie must be set');
    assert.equal((await call('/api/auth/me')).json.user.id, admin.id);
    const created = await call('/api/admin/users', { method: 'POST', body: { login: 'member', password: pw, role: 'member' } });
    assert.equal(created.status, 201);
    assert.equal((await call('/api/admin/users')).json.users.length, 2);
    assert.equal((await call(`/api/admin/users/${created.json.id}`, { method: 'PATCH', body: { status: 'disabled' } })).json.status, 'disabled');
    assert.equal((await call('/api/admin/users/999', { method: 'PATCH', body: { status: 'active' } })).status, 404);
    assert.equal((await call('/api/nope')).status, 404);
    await call('/api/auth/logout', { method: 'POST' });
    assert.equal((await call('/api/auth/me')).status, 401);
    assert.equal(cookies.has('lp_session'), false);
});

test('HTTP: a member session can reach /api/auth/me but not the admin API', async t => {
    const { auth, call } = await makeServer(t);
    auth.createUser({ login: 'admin', password: pw, role: 'admin' });
    auth.createUser({ login: 'member', password: pw });
    assert.equal((await call('/api/auth/login', { method: 'POST', body: { login: 'member', password: pw } })).status, 200);
    assert.equal((await call('/api/auth/me')).json.user.login, 'member');
    assert.deepEqual((await call('/api/admin/users')).json, { error: 'admin_required' });
    assert.equal((await call('/api/admin/users', { method: 'POST', body: { login: 'x', password: pw } })).status, 403);
});

test('HTTP: a signup creates only a pending request until an admin approves it', async t => {
    const { auth, call, cookies } = await makeServer(t);
    auth.createUser({ login: 'reviewer', password: pw, role: 'admin' });
    const login = (name, password = pw) => call('/api/auth/login', { method: 'POST', body: { login: name, password } });
    const request = { name: 'New Student', email: ' New.StUdent@LATECH.EDU ', login: 'NewStudent', password: pw, role: 'admin', studentId: '01234567' };
    const submitted = await call('/api/auth/signup', { method: 'POST', body: request });
    assert.equal(submitted.status, 202);
    assert.deepEqual(submitted.json, { status: 'pending' });
    assert.equal(cookies.size, 0);
    assert.equal(auth.getUserByLogin('newstudent'), null);
    assert.equal((await login('newstudent')).status, 401);
    assert.equal((await call('/api/admin/signups')).status, 401);

    await login('reviewer');
    const list = await call('/api/admin/signups');
    assert.equal(list.headers.get('cache-control'), 'no-store');
    const [pending] = list.json.pending;
    assert.deepEqual(Object.keys(pending).sort(), ['createdAt', 'email', 'id', 'login', 'name', 'status', 'studentId']);
    assert.equal(pending.studentId, '01234567');
    assert.equal(pending.email, 'new.student@latech.edu');
    assert.equal(pending.name, 'New Student');
    const decision = body => call(`/api/admin/signups/${pending.id}`, { method: 'PATCH', body });
    const accepted = await decision({ decision: 'approve', role: 'admin' });
    assert.equal(accepted.status, 200);
    assert.equal(Object.hasOwn(accepted.json, 'studentId'), false);
    assert.equal((await decision({ decision: 'decline' })).status, 409);
    const updated = (await call('/api/admin/signups')).json;
    assert.deepEqual(updated.pending, []);
    assert.equal(updated.recent[0].reviewedBy, 'reviewer');
    assert.equal(updated.recent[0].status, 'approved');
    assert.equal(Object.hasOwn(updated.recent[0], 'studentId'), false);
    assert.ok(updated.recent[0].reviewedAt);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(auth.dataDir, 'auth.sqlite'), { readOnly: true });
    t.after(() => db.close());
    const storedId = db.prepare('SELECT student_id FROM signup_requests WHERE id = ?');
    const clear = headers => call(`/api/admin/signups/${pending.id}/student-id`, { method: 'DELETE', headers });
    assert.equal(storedId.get(pending.id).student_id, '01234567');
    assert.deepEqual(updated.roster, [{ id: pending.id, name: pending.name, email: pending.email, studentId: '01234567' }]);
    assert.equal((await clear({ 'x-requested-with': 'form' })).status, 403);
    assert.equal((await clear()).status, 204);
    assert.equal(storedId.get(pending.id).student_id, null);
    assert.deepEqual((await call('/api/admin/signups')).json.roster, []);
    assert.equal((await call('/api/admin/signups')).json.recent[0].status, 'approved');
    await call('/api/auth/logout', { method: 'POST' });
    const approved = await login('newstudent');
    assert.equal(approved.status, 200);
    assert.equal(approved.json.user.role, 'member');
    assert.equal((await call('/api/admin/signups')).status, 403);
    assert.equal((await decision({ decision: 'approve' })).status, 403);
    assert.equal((await clear()).status, 403);
});

test('HTTP: new signup requests require exactly eight ASCII digits for student ID', async t => {
    const { call, auth } = await makeServer(t);
    const body = { name: 'New Applicant', email: 'applicant@latech.edu', login: 'applicant', password: pw };
    for (const studentId of [undefined, null, 12345678, '1234567', '123456789', '1234-678', '１２３４５６７８', '12345678\n']) {
        const result = await call('/api/auth/signup', { method: 'POST', body: { ...body, studentId } });
        assert.equal(result.status, 400, `student ID: ${JSON.stringify(studentId)}`);
        assert.match(result.json.error, /student ID.*8 digits/i);
    }
    assert.deepEqual(auth.signups.list().pending, []);
});

test('opening a pre-student-ID database preserves existing signup requests and accounts', t => {
    const { DatabaseSync } = require('node:sqlite');
    const { openAuth, hashPassword } = require('../auth-store');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-legacy-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const open = () => openAuth({ dataDir, scrypt: fastScrypt });
    const old = new DatabaseSync(path.join(dataDir, 'auth.sqlite'));
    old.exec(`CREATE TABLE signup_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL, login TEXT NOT NULL,
        password_hash TEXT, status TEXT NOT NULL, createdAt TEXT NOT NULL, reviewedAt TEXT, reviewedBy TEXT,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
    ) STRICT;`);
    old.exec('PRAGMA foreign_keys=OFF');
    old.prepare(`INSERT INTO signup_requests (name, email, login, password_hash, status, createdAt)
        VALUES ('Legacy Student', 'legacy@latech.edu', 'legacy', ?, 'pending', '2026-01-01')`).run(hashPassword(pw, fastScrypt));
    old.close();
    const auth = open();
    t.after(() => auth.close());
    const [legacy] = auth.signups.list().pending;
    assert.equal(legacy.studentId, null);
    assert.equal(auth.signups.review(legacy.id, 'approve', 'reviewer').status, 'approved');
    const reopened = open();
    t.after(() => reopened.close());
    assert.equal(reopened.getUserByLogin('legacy').role, 'member');
    assert.equal(reopened.signups.list().recent[0].status, 'approved');
});

test('HTTP: signup UI and API require HTTPS unless explicitly enabled for local testing', async t => {
    const { call } = await makeServer(t, { allowInsecureSignup: false });
    const page = await call('/signup.html', { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), 'https://latechphoto.club/signup.html');
    assert.equal((await call('/api/auth/signup', { method: 'POST', body: {} })).status, 403);
});

test('HTTP: signup works behind a trusted HTTPS reverse proxy and uses the client IP', async t => {
    const { call, open } = await makeServer(t, { allowInsecureSignup: false, trustProxy: 1 });
    const headers = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.42' };
    assert.equal((await call('/signup.html', { headers })).status, 200);
    const body = { name: 'Proxy Test', email: 'proxy-test@latech.edu', login: 'proxy-test', password: pw, studentId: '01234567' };
    assert.equal((await call('/api/auth/signup', { method: 'POST', headers, body })).status, 202);
    const reopened = open();
    t.after(() => reopened.close());
    for (let i = 0; i < 19; i++) assert.equal(reopened.signups.takeAttempt(headers['x-forwarded-for']), 0);
    assert.ok(reopened.signups.takeAttempt(headers['x-forwarded-for']) > 0);
    assert.equal(reopened.signups.takeAttempt('127.0.0.1'), 0);
});

test('HTTP: local Cloudflare Tunnel supplies HTTPS and the signup rate-limit address without proxy configuration', async t => {
    const { call, open } = await makeServer(t, { allowInsecureSignup: false });
    const headers = { 'x-forwarded-proto': 'https', 'cf-connecting-ip': '192.0.2.47' };
    assert.equal((await call('/signup.html', { headers })).status, 200);
    const body = { name: 'Tunnel Test', email: 'tunnel-test@latech.edu', login: 'tunnel-test', password: pw, studentId: '01234567' };
    assert.equal((await call('/api/auth/signup', { method: 'POST', headers, body })).status, 202);
    const plain = { ...headers, 'x-forwarded-proto': 'http' };
    assert.equal((await call('/signup.html', { headers: plain })).status, 302);
    const blocked = await call('/api/auth/signup', { method: 'POST', headers: plain, body });
    assert.deepEqual(blocked.json, { error: 'https_required' });
    assert.equal((await call('/api/admin/signups', { headers: plain })).json.error, 'https_required');
    assert.equal((await call('/api/admin/signups/1/student-id', { headers: plain, method: 'DELETE' })).json.error, 'https_required');
    assert.equal((await call('/api/admin/signups', { headers })).status, 401);
    const reopened = open();
    t.after(() => reopened.close());
    for (let i = 0; i < 19; i++) assert.equal(reopened.signups.takeAttempt('192.0.2.47'), 0);
    assert.ok(reopened.signups.takeAttempt('192.0.2.47') > 0);
    assert.equal(reopened.signups.takeAttempt('127.0.0.1'), 0);
});

test('signup connection only accepts tunnel metadata from loopback with a valid client IP', () => {
    const signupConnection = require('../signup-connection');
    const request = (peer, client) => ({
        socket: { remoteAddress: peer }, secure: false, ip: peer,
        get: header => ({ 'CF-Connecting-IP': client, 'X-Forwarded-Proto': 'https' }[header]),
    });
    assert.deepEqual(signupConnection(request('192.0.2.5', '192.0.2.47')), { secure: false, ip: '192.0.2.5' });
    assert.deepEqual(signupConnection(request('127.0.0.1', 'invalid')), { secure: false, ip: '127.0.0.1' });
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
        assert.deepEqual(signupConnection(request(peer, '2001:db8::47')), { secure: true, ip: '2001:db8::47' });
    }
});

test('HTTP: signup attempts are limited per IP even across different or invalid addresses', async t => {
    const { call, open } = await makeServer(t);
    for (let i = 0; i < 20; i++) {
        const result = await call('/api/auth/signup', { method: 'POST', body: { email: `fake${i}@example.com` } });
        assert.equal(result.status, 400);
    }
    const limited = await call('/api/auth/signup', {
        method: 'POST', body: { name: 'Stray Student', email: 'stray@latech.edu', login: 'stray', password: pw },
        headers: { 'x-forwarded-for': '10.0.0.5' },
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    const reopened = open();
    t.after(() => reopened.close());
    assert.equal(reopened.signups.takeAttempt('127.0.0.1') > 0, true);
    assert.equal(reopened.signups.takeAttempt('127.0.0.2'), 0);
});

test('HTTP: decline creates no account and clears the password hash and student ID', async t => {
    const { auth, call, dataDir } = await makeServer(t);
    const reviewer = auth.createUser({ login: 'reviewer', password: pw, role: 'admin' });
    const request = { name: 'A Student', email: 'student@latech.edu', login: 'student', password: pw, studentId: '01234567' };
    const submit = (body, headers) => call('/api/auth/signup', { method: 'POST', body, headers });
    assert.equal((await submit(request, { 'x-requested-with': 'form' })).status, 403);
    for (const email of ['student@latech.edu.example.com', 'student+other@latech.edu', 'student@@latech.edu']) {
        assert.equal((await submit({ ...request, email })).status, 400);
    }
    assert.equal((await submit(request)).status, 202);
    assert.equal((await submit({ ...request, email: ' STUDENT@LATECH.EDU ', name: 'Replacement', login: 'alternate' })).status, 202);
    const [pending] = auth.signups.list().pending;
    assert.equal(pending.name, 'A Student');
    assert.equal(auth.signups.list().pending.length, 1);
    assert.equal((await submit({ ...request, email: 'other@latech.edu' })).status, 409);
    const url = `/api/admin/signups/${pending.id}`;
    const opts = { method: 'PATCH', body: { decision: 'decline' } };
    assert.equal((await call(url, opts)).status, 401);
    await call('/api/auth/login', { method: 'POST', body: { login: reviewer.login, password: pw } });
    assert.equal((await call(url, { ...opts, headers: { 'x-requested-with': 'form' } })).status, 403);
    assert.equal((await call(url, opts)).json.status, 'declined');
    assert.equal(auth.getUserByLogin('student'), null);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(dataDir, 'auth.sqlite'), { readOnly: true });
    t.after(() => db.close());
    const declined = db.prepare('SELECT password_hash, student_id FROM signup_requests WHERE id = ?').get(pending.id);
    assert.equal(declined.password_hash, null);
    assert.equal(declined.student_id, null);
    assert.equal((await submit(request)).status, 202, 'a declined applicant may reapply');
    assert.equal(auth.signups.list().pending.length, 1);
});
