const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { openAuth } = require('../auth-store');
const { createApp } = require('../index');

const base = '/api/admin/officers';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQMAAABIeJ9nAAAAA1BMVEVGgrQW1EH0AAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC', 'base64');

async function fixture(t) {
    const { openOfficers } = require('../officers-store');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-officers-test-'));
    const auth = openAuth({ dataDir });
    const officers = openOfficers({ dataDir });
    const gallery = { dataDir, list: () => [], hasAsset: () => false, imagesDir: dataDir };
    const server = createApp(gallery, auth, undefined, { officers }).listen(0, '127.0.0.1');
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        officers.close();
        auth.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });
    await once(server, 'listening');
    const session = role => auth.createSession(auth.createUser({ login: role, password: 'test fixture password', role }).id);
    const admin = session('admin');
    const member = session('member');
    const call = (url, { method = 'GET', user, csrf = true, body } = {}) => fetch(`http://127.0.0.1:${server.address().port}${url}`, {
        method, body: body instanceof FormData ? body : body && JSON.stringify(body),
        headers: {
            ...(user && { cookie: `lp_session=${user}` }),
            ...(csrf && { 'x-requested-with': 'fetch' }),
            ...(body && !(body instanceof FormData) && { 'content-type': 'application/json' }),
        },
    });
    const list = async () => (await (await call(base, { user: admin })).json()).officers;
    return { admin, member, call, list, openOfficers, dataDir };
}

function form({ name = 'Taylor Test', role = 'Treasurer', bio = 'Keeps the club organized.', photo, filename = 'portrait.png', removePortrait = false } = {}) {
    const data = new FormData();
    for (const [key, value] of Object.entries({ name, role, bio })) data.append(key, value);
    if (photo) data.append('portrait', new Blob([photo]), filename);
    if (removePortrait) data.append('removePortrait', 'true');
    return data;
}

test('the existing officer roster is seeded and remains visible without browser JavaScript', async t => {
    const { call, list, member } = await fixture(t);
    assert.equal((await call(base)).status, 401);
    assert.equal((await call(base, { user: member })).status, 403);
    const officers = await list();
    assert.deepEqual(officers.map(officer => officer.name), ['Cason Smith', 'Sky Dycus', 'Abbie Wallen']);
    const html = await (await call('/About_Us.html')).text();
    for (const officer of officers) {
        assert.ok(html.includes(officer.name));
        const portrait = await call(officer.portrait);
        assert.equal(portrait.status, 200);
        await portrait.arrayBuffer();
    }
    assert.ok(html.includes('Meet the club officers'));
});

test('admins can edit the public roster and other visitors cannot', async t => {
    const { call, list, admin, member, openOfficers, dataDir } = await fixture(t);
    const [cason] = await list();
    const edit = `${base}/${cason.id}`;
    const record = { name: 'Cason & friends', role: 'President', bio: 'Film < digital? You decide.' };
    assert.equal((await call(edit, { method: 'PUT', body: form(record) })).status, 401);
    assert.equal((await call(edit, { method: 'PUT', body: form(record), user: member })).status, 403);
    assert.equal((await call(edit, { method: 'PUT', body: form(record), user: admin, csrf: false })).status, 403);
    const saved = await call(edit, { method: 'PUT', body: form(record), user: admin });
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.equal((await saved.json()).portrait, cason.portrait);
    const html = await (await call('/About_Us.html')).text();
    assert.match(html, /Cason &amp; friends/);
    assert.match(html, /Film &lt; digital\?/);
    assert.doesNotMatch(html, /Cason Smith/);
    const reopened = openOfficers({ dataDir });
    try { assert.equal(reopened.list()[0].name, record.name); }
    finally { reopened.close(); }
});

test('admins can add, move and remove a profile and its uploaded portrait', async t => {
    const { call, list, admin } = await fixture(t);
    const initial = await list();
    const result = await call(base, { method: 'POST', body: form({ photo: png }), user: admin });
    assert.equal(result.status, 201, await result.clone().text());
    const added = await result.json();
    const portrait = await call(added.portrait);
    assert.equal(portrait.status, 200);
    assert.equal(portrait.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await portrait.arrayBuffer()).toString('ascii', 8, 12), 'WEBP');
    const move = await call(`${base}/${added.id}/move`, { method: 'POST', body: { direction: 'up' }, user: admin });
    assert.equal(move.status, 204);
    assert.deepEqual((await list()).map(item => item.id), [initial[0].id, initial[1].id, added.id, initial[2].id]);
    const updated = await call(`${base}/${added.id}`, { method: 'PUT', body: form({ photo: png }), user: admin });
    assert.equal(updated.status, 200);
    const replacement = (await updated.json()).portrait;
    assert.notEqual(replacement, added.portrait);
    assert.equal((await call(added.portrait)).status, 404);
    assert.equal((await call(replacement)).status, 200);
    assert.equal((await call(`${base}/${added.id}`, { method: 'DELETE', user: admin })).status, 204);
    assert.equal((await call(replacement)).status, 404);
    assert.deepEqual(await list(), initial);
});

test('bad officer or portrait inputs leave existing records unchanged', async t => {
    const { call, list, admin } = await fixture(t);
    const before = await list();
    const put = body => call(`${base}/${before[0].id}`, { method: 'PUT', body, user: admin });
    assert.equal((await put(form({ name: '   ' }))).status, 400);
    assert.equal((await put(form({ photo: png, filename: 'portrait.jpg' }))).status, 422);
    assert.equal((await put(form({ photo: png, removePortrait: true }))).status, 400);
    assert.equal((await put(form({ photo: Buffer.alloc(8 * 1024 * 1024 + 1) }))).status, 413);
    assert.deepEqual(await list(), before);
    const removed = await put(form({ removePortrait: true }));
    assert.equal(removed.status, 200);
    assert.equal((await removed.json()).portrait, null);
});
