const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { openAuth } = require('../auth-store');
const { openEvents } = require('../events-store');
const { createApp } = require('../index');

const input = {
    title: 'Photo walk, downtown',
    startsLocal: '2090-07-15T18:30',
    endsLocal: '2090-07-15T20:00',
    location: 'TVAC; room 111',
    description: 'Bring a phone or camera.\r\nMeet by the door. ' + '📷'.repeat(24),
};

async function fixture(t) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-test-'));
    const auth = openAuth({ dataDir });
    let events, server;
    t.after(async () => {
        if (server) await new Promise(resolve => server.close(resolve));
        events?.close();
        auth.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });
    const gallery = { dataDir, list: () => [], hasAsset: () => false, imagesDir: dataDir };
    events = openEvents({ dataDir });
    server = createApp(gallery, auth, events).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const call = (url, { method = 'GET', user, body, csrf = true } = {}) => fetch(
        `http://127.0.0.1:${server.address().port}${url}`, {
            method,
            headers: {
                ...(user && { cookie: `lp_session=${user}` }),
                ...(body && { 'content-type': 'application/json' }),
                ...(csrf && { 'x-requested-with': 'fetch' }),
            },
            body: body && JSON.stringify(body),
        });
    function session(role) {
        const { id } = auth.createUser({ login: role, password: 'test fixture password', role });
        return auth.createSession(id);
    }
    return { call, session, dataDir };
}

async function publish(call, user, body = input) {
    const response = await call('/api/admin/events', { method: 'POST', user, body });
    assert.equal(response.status, 201);
    return response.json();
}

test('only signed-in admins with the CSRF header can publish an event', async t => {
    const { call, session } = await fixture(t);
    const post = { method: 'POST', body: input };
    assert.equal((await call('/api/admin/events', post)).status, 401);
    assert.equal((await call('/api/admin/events', { ...post, user: session('member') })).status, 403);
    const user = session('admin');
    assert.equal((await call('/api/admin/events', { ...post, user, csrf: false })).status, 403);
    const event = await publish(call, user);
    const publicList = await call('/api/events');
    assert.equal(publicList.status, 200);
    assert.deepEqual((await publicList.json()).events, [event]);
    assert.equal(event.startsAt, '2090-07-15T23:30:00.000Z');
});

test('the public calendar download uses UTC and safely folds and escapes event text', async t => {
    const { call, session } = await fixture(t);
    const event = await publish(call, session('admin'));
    const calendar = await call(`/api/events/${event.id}.ics`);
    assert.equal(calendar.status, 200);
    assert.match(calendar.headers.get('content-type'), /^text\/calendar; charset=utf-8$/i);
    assert.match(calendar.headers.get('content-disposition'), /^attachment; .*\.ics/i);
    const text = await calendar.text();
    assert.ok(text.endsWith('END:VCALENDAR\r\n'));
    for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
    const unfolded = text.replace(/\r\n /g, '');
    assert.ok(unfolded.includes(`UID:${event.id}@latechphoto.club\r\n`));
    assert.ok(unfolded.includes('DTSTART:20900715T233000Z\r\nDTEND:20900716T010000Z\r\n'));
    assert.ok(unfolded.includes('SUMMARY:Photo walk\\, downtown\r\n'));
    assert.ok(unfolded.includes('LOCATION:TVAC\\; room 111\r\n'));
    assert.ok(unfolded.includes('DESCRIPTION:Bring a phone or camera.\\nMeet by the door. ' + '📷'.repeat(24) + '\r\n'));
    assert.equal((await call('/api/events/missing.ics')).status, 404);
});

test('admin edits and deletes persist, while the public list hides completed events', async t => {
    const { call, session, dataDir } = await fixture(t);
    const user = session('admin');
    const member = session('member');
    const event = await publish(call, user);
    await publish(call, user, { ...input, startsLocal: '2001-01-01T18:30', endsLocal: '2001-01-01T20:00' });
    assert.equal((await (await call('/api/events')).json()).events.length, 1);
    assert.equal((await (await call('/api/admin/events', { user })).json()).events.length, 2);
    const url = `/api/admin/events/${event.id}`;
    const edit = { method: 'PUT', body: { ...input, title: 'Rescheduled photo walk' } };
    assert.equal((await call(url, { ...edit, user: member })).status, 403);
    assert.equal((await call(url, { ...edit, user })).status, 200);
    const second = openEvents({ dataDir });
    try { assert.equal(second.get(event.id).title, 'Rescheduled photo walk'); }
    finally { second.close(); }
    const calendar = await (await call(`/api/events/${event.id}.ics`)).text();
    assert.match(calendar, /SEQUENCE:1\r\n/);
    assert.match(calendar, /SUMMARY:Rescheduled photo walk\r\n/);
    assert.equal((await call(url, { method: 'DELETE', user, csrf: false })).status, 403);
    assert.equal((await call(url, { method: 'DELETE', user })).status, 204);
    assert.equal((await call(`/api/events/${event.id}.ics`)).status, 404);
    assert.deepEqual((await (await call('/api/events')).json()).events, []);
});

test('event publishing rejects invalid dates, reversed ranges and DST gaps or repeated times', async t => {
    const { call, session } = await fixture(t);
    const user = session('admin');
    for (const override of [
        { startsLocal: '2027-02-29T09:00' },
        { startsLocal: '9999-12-31T23:00' },
        { endsLocal: input.startsLocal },
        { startsLocal: '2027-03-14T02:30' },
        { startsLocal: '2027-11-07T01:30' },
        { title: '   ' },
        { location: 'TVAC\nOTHER:value' },
    ]) {
        const response = await call('/api/admin/events', { method: 'POST', user, body: { ...input, ...override } });
        assert.equal(response.status, 400, JSON.stringify(override));
        assert.ok((await response.json()).error);
    }
    const winter = await publish(call, user, { ...input, startsLocal: '2090-01-08T18:30', endsLocal: '2090-01-08T20:00' });
    assert.equal(winter.startsAt, '2090-01-09T00:30:00.000Z');
});
