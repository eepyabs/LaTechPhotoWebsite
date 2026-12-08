const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const { openAuth } = require('../auth-store');
const { openGallery } = require('../gallery-store');
const { createApp } = require('../index');

const apiPath = '/api/admin/submissions';
const id = 'img_0123_ABCD';
const entry = {
    id, fileName: `${id}.png`, title: 'Winter light', photographer: 'Club member',
    submittedAt: '2026-12-07T18:00:00.000Z', submittedByTag: 'member',
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQMAAABIeJ9nAAAAA1BMVEVGgrQW1EH0AAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC', 'base64');

async function fixture(t) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-audit-test-'));
    const auditDir = path.join(dataDir, 'audit');
    fs.mkdirSync(auditDir);
    const gallery = openGallery({ dataDir });
    const auth = openAuth({ dataDir });
    let server;
    t.after(async () => {
        if (server) await new Promise(resolve => server.close(resolve));
        auth.close();
        gallery.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });
    const manifest = path.join(auditDir, 'submissions.json');
    function pending(items, image = png) {
        fs.writeFileSync(manifest, JSON.stringify(items));
        if (image) fs.writeFileSync(path.join(auditDir, entry.fileName), image);
    }
    pending([entry]);
    server = createApp(gallery, auth, undefined, { auditDir }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const session = role => auth.createSession(auth.createUser({ login: role, password: 'test fixture password', role }).id);
    const admin = session('admin');
    const member = session('member');
    function call(url, { method = 'GET', user = admin, csrf = true, body } = {}) {
        return fetch(`http://127.0.0.1:${server.address().port}${url}`, {
            method, body,
            headers: { ...(user && { cookie: `lp_session=${user}` }), ...(csrf && { 'x-requested-with': 'fetch' }) },
        });
    }
    const list = async () => (await (await call(apiPath)).json()).submissions;
    return { admin, member, call, list, pending, manifest, auditDir, gallery, dataDir };
}

test('existing Discord submissions and pending images are private to admins', async t => {
    const { call, member, list } = await fixture(t);
    const imageUrl = `${apiPath}/${id}/image`;
    for (const url of [apiPath, imageUrl]) {
        const anonymous = await call(url, { user: null });
        assert.equal(anonymous.status, 401);
        assert.equal(anonymous.headers.get('cache-control'), 'no-store');
        assert.equal((await call(url, { user: member })).status, 403);
    }
    assert.deepEqual(await list(), [{
        id, title: entry.title, photographer: entry.photographer,
        submittedAt: entry.submittedAt, submittedByTag: entry.submittedByTag, imageUrl,
    }]);
    const image = await call(imageUrl);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(image.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    assert.equal((await call(`/gallery/images/${entry.fileName}`, { user: null })).status, 404);
    assert.equal((await call(`/picaudit/${entry.fileName}`, { user: null })).status, 404);
});

test('approval converts a queued photo, publishes both variants, and removes the pending entry', async t => {
    const { call, member, list, auditDir, gallery } = await fixture(t);
    const url = `${apiPath}/${id}/approve`;
    assert.equal((await call(url, { method: 'POST', user: member })).status, 403);
    assert.equal((await call(url, { method: 'POST', csrf: false })).status, 403);
    const result = await call(url, { method: 'POST' });
    assert.equal(result.status, 204, await result.text());
    const entries = (await (await call('/gallery-data', { user: null })).json()).filter(photo => photo.id === id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].title, entry.title);
    for (const variant of ['full', 'preview']) {
        const asset = await call(entries[0][variant], { user: null });
        assert.equal(asset.status, 200);
        assert.ok((await asset.arrayBuffer()).byteLength > 0);
    }
    assert.deepEqual(await list(), []);
    assert.equal(fs.existsSync(path.join(auditDir, entry.fileName)), false);
    assert.equal((await call(url, { method: 'POST' })).status, 409);
    assert.equal(gallery.list().filter(photo => photo.id === id).length, 1);
});

test('rejection removes the pending file without publishing it', async t => {
    const { call, list, gallery, auditDir } = await fixture(t);
    const url = `${apiPath}/${id}/reject`;
    assert.equal((await call(url, { method: 'POST', user: null })).status, 401);
    assert.equal((await call(url, { method: 'POST' })).status, 204);
    assert.deepEqual(await list(), []);
    assert.equal(fs.existsSync(path.join(auditDir, entry.fileName)), false);
    assert.equal(gallery.list().some(photo => photo.id === id), false);
    assert.equal((await call(`${apiPath}/${id}/approve`, { method: 'POST' })).status, 409);
});

test('a conversion failure keeps the photo in the queue', async t => {
    const { pending, call, list, gallery } = await fixture(t);
    pending([entry], png.subarray(0, 24));
    assert.equal((await call(`${apiPath}/${id}/approve`, { method: 'POST' })).status, 422);
    assert.equal((await list())[0].id, id);
    assert.equal(gallery.list().some(photo => photo.id === id), false);
});

test('submissions and decisions are shared with an independent bot process', async t => {
    const { call, list, gallery, auditDir, dataDir } = await fixture(t);
    // The child uses the same store API that the Discord bot uses, without logging in to Discord.
    const script = `
        const [dataDir, dir, id, png] = process.argv.slice(1);
        const gallery = require('./gallery-store').openGallery({ dataDir });
        const audit = require('./audit-store').openAudit({ gallery, dir });
        try {
            audit.reject(id);
            console.log(audit.enqueue({ title: 'From Discord', photographer: 'Club member',
                originalName: 'submission.png', bytes: Buffer.from(png, 'base64') }).id);
        } finally { gallery.close(); }
    `;
    const child = spawn(process.execPath, ['-e', script, dataDir, auditDir, id, png.toString('base64')], {
        cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '', errors = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { errors += data; });
    assert.equal((await once(child, 'close'))[0], 0, errors);
    const submitted = output.trim();
    assert.deepEqual((await list()).map(item => [item.id, item.title]), [[submitted, 'From Discord']]);
    assert.equal((await call(`${apiPath}/${id}/approve`, { method: 'POST' })).status, 409);
    assert.equal((await call(`${apiPath}/${submitted}/approve`, { method: 'POST' })).status, 204);
    assert.equal(gallery.list().some(photo => photo.id === submitted), true);
    assert.deepEqual(await list(), []);
});

test('competing approval and rejection can only resolve a submission once', async t => {
    const { call, list, gallery } = await fixture(t);
    const [approval, rejection] = await Promise.all(['approve', 'reject'].map(action =>
        call(`${apiPath}/${id}/${action}`, { method: 'POST' })));
    assert.deepEqual([approval.status, rejection.status].sort(), [204, 409]);
    assert.equal(gallery.list().some(photo => photo.id === id), approval.status === 204);
    assert.deepEqual(await list(), []);
});

function photoForm({ title = 'Café at dusk', photographer = 'Club photographer', bytes = png, name = 'camera.png' } = {}) {
    const form = new FormData();
    form.append('title', title);
    form.append('photographer', photographer);
    form.append('photo', new Blob([bytes]), name);
    return form;
}

const memberPath = '/api/account/submissions';

test('a signed-in member can submit a photo to the shared moderation queue', async t => {
    const { call, member, list, gallery } = await fixture(t);
    const post = options => call(memberPath, { method: 'POST', user: member, body: photoForm(), ...options });
    assert.equal((await post({ user: null })).status, 401);
    assert.equal((await post({ csrf: false })).status, 403);
    const form = photoForm();
    form.append('submittedByTag', 'admin'); // Queue attribution must come from the session.
    const response = await post({ body: form });
    assert.equal(response.status, 201, await response.clone().text());
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { id: uploaded } = await response.json();
    const queued = (await list()).find(photo => photo.id === uploaded);
    assert.equal(queued.title, 'Café at dusk');
    assert.equal(queued.photographer, 'Club photographer');
    assert.equal(queued.submittedByTag, 'member');
    assert.equal((await call(queued.imageUrl, { user: member })).status, 403);
    assert.deepEqual(Buffer.from(await (await call(queued.imageUrl)).arrayBuffer()), png);
    assert.equal(gallery.list().some(photo => photo.id === uploaded), false);
});

test('a large website photo is compressed before it enters the review queue', async t => {
    const { call, member, list, gallery } = await fixture(t);
    const args = ['-size', '3400x1050', 'gradient:navy-gold', '-depth', '8',
        '-define', 'png:compression-level=0', 'PNG24:-'];
    let original;
    try { original = execFileSync('magick', args, { maxBuffer: 32 * 1024 * 1024 }); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        original = execFileSync('convert', args, { maxBuffer: 32 * 1024 * 1024 });
    }
    assert.ok(original.length > 8 * 1024 * 1024);
    const response = await call(memberPath, { method: 'POST', user: member, body: photoForm({ bytes: original }) });
    assert.equal(response.status, 201, await response.clone().text());
    const { id: uploaded } = await response.json();
    const queued = (await list()).find(photo => photo.id === uploaded);
    const image = await call(queued.imageUrl);
    assert.equal(image.headers.get('content-type'), 'image/webp');
    const compressed = Buffer.from(await image.arrayBuffer());
    assert.ok(compressed.length < 4 * 1024 * 1024);
    let size;
    const options = { input: compressed, encoding: 'utf8' };
    try { size = execFileSync('magick', ['identify', '-format', '%wx%h', 'webp:-'], options); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        size = execFileSync('identify', ['-format', '%wx%h', 'webp:-'], options);
    }
    assert.equal(size, '3200x988');
    assert.equal(gallery.list().some(photo => photo.id === uploaded), false);
    assert.equal((await call(`${apiPath}/${uploaded}/approve`, { method: 'POST' })).status, 204);
    assert.equal(gallery.list().some(photo => photo.id === uploaded), true);
});

test('invalid uploads do not modify the moderation queue', async t => {
    const { call, member, list } = await fixture(t);
    const post = body => call(memberPath, { method: 'POST', user: member, body });
    assert.equal((await post(photoForm({ title: '  ' }))).status, 400);
    assert.equal((await post(photoForm({ photographer: 'x'.repeat(81) }))).status, 400);
    assert.equal((await post(photoForm({ name: 'camera.svg' }))).status, 422);
    assert.equal((await post(photoForm({ name: 'camera.jpg' }))).status, 422);
    assert.equal((await post(photoForm({ bytes: Buffer.alloc(30) }))).status, 422);
    const invalidLarge = Buffer.alloc(9 * 1024 * 1024);
    png.copy(invalidLarge, 0, 0, 8);
    assert.equal((await post(photoForm({ bytes: invalidLarge }))).status, 422);
    assert.equal((await post(photoForm({ bytes: Buffer.alloc(32 * 1024 * 1024 + 1) }))).status, 413);
    assert.equal((await post(photoForm({ bytes: Buffer.alloc(33 * 1024 * 1024) }))).status, 413);
    assert.equal((await post('not multipart')).status, 415);
    const duplicate = photoForm();
    duplicate.append('photo', new Blob([png]), 'second.png');
    assert.equal((await post(duplicate)).status, 400);
    assert.deepEqual((await list()).map(photo => photo.id), [id]);
});

test('the pending upload cap is per account and frees a slot when a photo is reviewed', async t => {
    const { call, member, list } = await fixture(t);
    const post = user => call(memberPath, { method: 'POST', user, body: photoForm() });
    for (let n = 0; n < 10; n++) assert.equal((await post(member)).status, 201);
    assert.equal((await post(member)).status, 429);
    assert.equal((await post(undefined)).status, 201);
    const uploaded = (await list()).find(photo => photo.submittedByTag === 'member' && photo.id !== id);
    assert.equal((await call(`${apiPath}/${uploaded.id}/reject`, { method: 'POST' })).status, 204);
    assert.equal((await post(member)).status, 201);
});
