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
    return { call, session, dataDir, events };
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

const weekly = {
    ...input, startsLocal: '2090-03-06T18:30', endsLocal: '2090-03-06T20:00',
    frequency: 'weekly', repeatUntil: '2090-03-20',
};

test('bounded weekly events stay at the same Central time across DST and export the whole series', async t => {
    const { call, session, events } = await fixture(t);
    const user = session('admin');
    const event = await publish(call, user, weekly);
    const adminList = await (await call('/api/admin/events', { user })).json();
    assert.equal(adminList.events[0].frequency, 'weekly');
    assert.equal(adminList.events[0].repeatUntil, '2090-03-20');
    const next = events.upcoming('2090-03-08T12:00:00.000Z')[0];
    assert.equal(next.id, event.id);
    assert.equal(next.startsAt, '2090-03-13T23:30:00.000Z');
    assert.equal(next.endsAt, '2090-03-14T01:00:00.000Z');
    assert.equal(events.upcoming('2090-03-21T01:00:00.000Z').length, 0);
    const calendar = await (await call(`/api/events/${event.id}.ics`)).text();
    assert.match(calendar, /BEGIN:VTIMEZONE\r\nTZID:America\/Chicago\r\n/);
    const vevent = calendar.split('BEGIN:VEVENT\r\n')[1];
    assert.match(vevent, /DTSTART;TZID=America\/Chicago:20900306T183000\r\n/);
    assert.match(vevent, /DTEND;TZID=America\/Chicago:20900306T200000\r\n/);
    assert.match(vevent, /RRULE:FREQ=WEEKLY;INTERVAL=1;COUNT=3\r\n/);
    assert.doesNotMatch(vevent, /RDATE:/);
});

test('admins can change the pattern, shorten the date range, or turn repeats off', async t => {
    const { call, session, events, dataDir } = await fixture(t);
    const user = session('admin');
    const event = await publish(call, user, weekly);
    const edit = `/api/admin/events/${event.id}`;
    const calendar = `/api/events/${event.id}.ics`;
    const replace = body => call(edit, { method: 'PUT', user, body });
    assert.equal((await replace({ ...weekly, frequency: 'daily', repeatUntil: '2090-03-07' })).status, 200);
    const reopened = openEvents({ dataDir });
    try {
        assert.equal(reopened.upcoming('2090-03-07T12:00:00.000Z')[0].startsAt, '2090-03-08T00:30:00.000Z');
        assert.equal(reopened.upcoming('2090-03-08T02:00:00.000Z').length, 0);
    } finally { reopened.close(); }
    assert.match(await (await call(calendar)).text(), /RRULE:FREQ=DAILY;INTERVAL=1;COUNT=2\r\n/);
    assert.equal((await replace({ ...weekly, frequency: 'none' })).status, 200);
    assert.doesNotMatch(await (await call(calendar)).text(), /RRULE:|VTIMEZONE/);
    assert.equal(events.upcoming('2090-03-08T12:00:00.000Z').length, 0);
});

test('event publishing validates the recurrence pattern and inclusive date range', async t => {
    const { call, session } = await fixture(t);
    const user = session('admin');
    for (const override of [
        { frequency: 'invalid' }, { repeatUntil: '' }, { repeatUntil: '2090-03-05' },
        { repeatUntil: '2090-03-12' }, { repeatUntil: '2090-02-30' }, { repeatUntil: '2091-04-01' },
    ]) {
        const response = await call('/api/admin/events', { method: 'POST', user, body: { ...weekly, ...override } });
        assert.equal(response.status, 400, JSON.stringify(override));
    }
    const event = await publish(call, user, { ...weekly, frequency: 'biweekly', repeatUntil: '2090-03-23' });
    const calendar = await (await call(`/api/events/${event.id}.ics`)).text();
    assert.match(calendar, /RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=2\r\n/);
});

test('monthly repeats skip months without the starting day and export a bounded series', async t => {
    const { call, session, events } = await fixture(t);
    const event = await publish(call, session('admin'), {
        ...input, startsLocal: '2090-01-31T18:30', endsLocal: '2090-01-31T20:00',
        frequency: 'monthly', repeatInterval: 1, repeatUntil: '2090-05-31',
    });
    assert.deepEqual(events.get(event.id).repeatStarts, ['2090-03-31T23:30:00.000Z', '2090-05-31T23:30:00.000Z']);
    const calendar = await (await call(`/api/events/${event.id}.ics`)).text();
    assert.match(calendar, /RRULE:FREQ=MONTHLY;INTERVAL=1;COUNT=3\r\n/);
});

test('custom repeat intervals persist and apply to the next occurrence and calendar export', async t => {
    const { call, session, dataDir } = await fixture(t);
    const user = session('admin');
    const event = await publish(call, user, { ...weekly, repeatInterval: 3, repeatUntil: '2090-04-20' });
    const reopened = openEvents({ dataDir });
    try {
        assert.equal(reopened.all()[0].repeatInterval, 3);
        assert.equal(reopened.upcoming('2090-03-10T12:00:00.000Z')[0].startsAt, '2090-03-27T23:30:00.000Z');
    } finally { reopened.close(); }
    const calendar = await (await call(`/api/events/${event.id}.ics`)).text();
    assert.match(calendar, /RRULE:FREQ=WEEKLY;INTERVAL=3;COUNT=3\r\n/);
    for (const repeatInterval of [0, 1.5, 32, '3', null]) {
        const response = await call(`/api/admin/events/${event.id}`, {
            method: 'PUT', user, body: { ...weekly, repeatInterval },
        });
        assert.equal(response.status, 400);
    }
});

test('public events are sorted by the next occurrence, not the original series start', async t => {
    const { call, session, events } = await fixture(t);
    const user = session('admin');
    const series = await publish(call, user, weekly);
    const later = await publish(call, user, { ...input, title: 'Later', startsLocal: '2090-03-15T18:30', endsLocal: '2090-03-15T20:00' });
    const sooner = await publish(call, user, { ...input, title: 'Sooner', startsLocal: '2090-03-10T18:30', endsLocal: '2090-03-10T20:00' });
    assert.deepEqual(events.upcoming('2090-03-08T12:00:00.000Z').map(event => event.id), [sooner.id, series.id, later.id]);
});

test('public events page has no hardcoded meeting or visible section headers', async t => {
    const { call } = await fixture(t);
    const page = await (await call('/Events.html')).text();
    assert.doesNotMatch(page, /Weekly meeting|Upcoming events|<h1>Club events/);
    assert.match(page, /data-events-list/);
});

test('opening an existing events database preserves existing one-time events and enables repeats', t => {
    const { DatabaseSync } = require('node:sqlite');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-legacy-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const old = new DatabaseSync(path.join(dataDir, 'events.sqlite'));
    old.exec(`CREATE TABLE events (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, startsAt TEXT NOT NULL, endsAt TEXT NOT NULL,
        location TEXT NOT NULL, description TEXT NOT NULL, updatedAt TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0, CHECK (endsAt > startsAt)
    ) STRICT;
    INSERT INTO events VALUES ('legacy', 'Original event', '2090-03-07T00:30:00.000Z',
        '2090-03-07T02:00:00.000Z', 'Studio', '', '2026-12-07T12:00:00.000Z', 0);`);
    old.close();
    const store = openEvents({ dataDir });
    try {
        assert.equal(store.all()[0].title, 'Original event');
        store.update('legacy', weekly);
    } finally { store.close(); }
    const reopened = openEvents({ dataDir });
    try { assert.equal(reopened.all()[0].repeatUntil, weekly.repeatUntil); }
    finally { reopened.close(); }
});

test('existing every-other-week events retain their schedule and revisions after migration', t => {
    const { DatabaseSync } = require('node:sqlite');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-v1-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const old = new DatabaseSync(path.join(dataDir, 'events.sqlite'));
    try {
        old.exec(`CREATE TABLE events (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, startsAt TEXT NOT NULL, endsAt TEXT NOT NULL,
            location TEXT NOT NULL, description TEXT NOT NULL, updatedAt TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0, frequency TEXT NOT NULL DEFAULT 'none'
                CHECK (frequency IN ('none', 'daily', 'weekly', 'biweekly')),
            repeatUntil TEXT, repeatStarts TEXT NOT NULL DEFAULT '[]', lastEndsAt TEXT,
            CHECK (endsAt > startsAt)
        ) STRICT;
        INSERT INTO events VALUES ('old-series', 'Film meetup', '2090-03-07T00:30:00.000Z',
            '2090-03-07T02:00:00.000Z', 'Studio', '', '2026-12-07T12:00:00.000Z', 4,
            'biweekly', '2090-03-20', '["2090-03-20T23:30:00.000Z"]', '2090-03-21T01:00:00.000Z');
        PRAGMA user_version=1;`);
    } finally { old.close(); }
    const store = openEvents({ dataDir });
    try {
        const event = store.get('old-series');
        assert.equal(event.frequency, 'weekly');
        assert.equal(event.repeatInterval, 2);
        assert.equal(event.revision, 4);
        assert.equal(store.upcoming('2090-03-08T12:00:00.000Z')[0].startsAt, '2090-03-20T23:30:00.000Z');
    } finally { store.close(); }
});
