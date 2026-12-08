const fs = require('node:fs');
const { mkdtemp, writeFile, stat, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const idPattern = /^img_\d{4,}_[a-f0-9]{4,16}$/i;
const maxBytes = 8 * 1024 * 1024;
const extensions = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' };
const maxPendingPerAccount = 10;

function matchesImageType(bytes, type) {
    if (type === 'jpeg') return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (type === 'png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    return type === 'webp' && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
}

class AuditError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function fileType(entry) {
    if (typeof entry?.id !== 'string' || !idPattern.test(entry.id) || typeof entry.fileName !== 'string') return null;
    const ext = path.extname(entry.fileName);
    return entry.fileName === entry.id + ext && Object.hasOwn(extensions, ext) ? extensions[ext] : null;
}

function readImage(dir, entry) {
    const type = fileType(entry);
    if (!type) return null;
    let fd;
    try {
        fd = fs.openSync(path.join(dir, entry.fileName), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.size < 12 || info.size > maxBytes) return null;
        const bytes = fs.readFileSync(fd);
        return matchesImageType(bytes, type) ? { bytes, type } : null;
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ELOOP') return null;
        throw error;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

async function convert(args, { cwd, failure = 'The photo could not be converted. It is still pending.' } = {}) {
    const options = { cwd, timeout: 30000, maxBuffer: 128 * 1024, killSignal: 'SIGKILL' };
    if (cwd) options.env = { ...process.env, MAGICK_TEMPORARY_PATH: cwd };
    try {
        try { await execFileAsync('magick', args, options); }
        catch (error) {
            if (error.code !== 'ENOENT') throw error;
            await execFileAsync('convert', args, options);
        }
    } catch (error) {
        if (error.code === 'ENOENT') throw new AuditError('ImageMagick is not installed on the server.', 503);
        throw new AuditError(failure, 422);
    }
}

function validateImage(bytes, ext) {
    if (!Object.hasOwn(extensions, ext)) throw new AuditError('Please submit a JPG, PNG, or WebP image.', 422);
    if (!Buffer.isBuffer(bytes) || bytes.length < 12 || !matchesImageType(bytes, extensions[ext])) {
        throw new AuditError('Choose a JPG, PNG, or WebP photo whose contents match the file extension.', 422);
    }
    return extensions[ext];
}

let activeCompressions = 0;

async function prepareWebsitePhoto(originalName, bytes) {
    const ext = path.extname(originalName).toLowerCase();
    const type = validateImage(bytes, ext);
    const targetBytes = 4 * 1024 * 1024;
    if (bytes.length <= targetBytes) return { bytes, imageExtension: ext };
    const failure = 'Could not compress this photo. Try exporting it as a smaller JPG or WebP.';
    return { bytes: await compressWebp(bytes, type, targetBytes, [[3200, 90], [2400, 84]], failure), imageExtension: '.webp' };
}

function prepareOfficerPortrait(originalName, bytes) {
    const type = validateImage(bytes, path.extname(originalName).toLowerCase());
    return compressWebp(bytes, type, 512 * 1024, [[1200, 85], [900, 80]],
        'Could not process this portrait. Try exporting it as a JPG or PNG.');
}

async function compressWebp(bytes, type, targetBytes, settings, failure) {
    if (activeCompressions >= 2) throw new AuditError('Photo processing is busy. Wait a moment and try again.', 503);
    activeCompressions++;
    let stage;
    try {
        stage = await mkdtemp(path.join(tmpdir(), 'club-upload-'));
        await writeFile(path.join(stage, 'source'), bytes, { mode: 0o600 });
        const output = path.join(stage, 'photo.webp');
        for (const [edge, quality] of settings) {
            await convert(['-limit', 'thread', '2', '-limit', 'memory', '128MiB', '-limit', 'map', '256MiB',
                '-limit', 'disk', '512MiB', `${type}:source[0]`, '-auto-orient', '-resize', `${edge}x${edge}>`,
                '-colorspace', 'sRGB', '-strip', '-quality', String(quality), 'photo.webp'], { cwd: stage, failure });
            if ((await stat(output)).size <= targetBytes) return await readFile(output);
        }
        throw new AuditError(failure, 422);
    } finally {
        try {
            if (stage) await rm(stage, { recursive: true, force: true });
        } finally { activeCompressions--; }
    }
}

function openAudit({ gallery, dir = process.env.GALLERY_AUDIT_DIR || path.join(__dirname, 'picaudit') } = {}) {
    if (!path.isAbsolute(dir)) throw new Error('GALLERY_AUDIT_DIR must be an absolute path');
    const manifest = path.join(dir, 'submissions.json');

    function list() {
        let input;
        try { input = fs.readFileSync(manifest, 'utf8'); }
        catch (error) {
            if (error.code === 'ENOENT') return [];
            throw error;
        }
        const entries = JSON.parse(input);
        if (!Array.isArray(entries)) throw new Error('Expected a list in submissions.json');
        return entries;
    }

    // Both processes keep the existing JSON format. A separate SQLite write
    // lock protects each read/modify/rename; it is released even on process exit.
    // Never wait for ImageMagick while holding this lock.
    function locked(operation) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const lock = new DatabaseSync(path.join(dir, '.queue-lock.sqlite'), { timeout: 5000 });
        try {
            lock.exec('BEGIN IMMEDIATE');
            const result = operation();
            lock.exec('COMMIT');
            return result;
        } finally { lock.close(); }
    }

    function save(entries) {
        const tmp = path.join(dir, `.${randomUUID()}.tmp`);
        try {
            fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), { flag: 'wx', mode: 0o600 });
            fs.renameSync(tmp, manifest);
        } finally { fs.rmSync(tmp, { force: true }); }
    }

    function pending(entries, id) {
        const entry = entries.find(item => item?.id === id);
        if (!entry) throw new AuditError('That submission is no longer pending.', 409);
        return entry;
    }

    function complete(entries, entry) {
        save(entries.filter(item => item?.id !== entry.id));
        if (fileType(entry)) {
            try { fs.unlinkSync(path.join(dir, entry.fileName)); }
            catch (error) {
                if (error.code !== 'ENOENT') console.error('Could not clean up reviewed photo:', error);
            }
        }
        return entry;
    }

    function samePhoto(a, b) {
        return a?.submittedAt === b.submittedAt && a?.title === b.title && a?.photographer === b.photographer;
    }

    function alreadyPublished(entry) {
        const photo = gallery.list().find(photo => photo.id === entry.id);
        if (photo && !samePhoto(photo, entry)) throw new AuditError('This submission ID belongs to a different gallery photo.', 409);
        return Boolean(photo);
    }

    async function approve(id) {
        let stage;
        try {
            const prepared = locked(() => {
                const entries = list();
                const entry = pending(entries, id);
                if (alreadyPublished(entry)) return { reviewed: complete(entries, entry) };
                const image = readImage(dir, entry);
                if (!image) throw new AuditError('The saved photo is missing or unreadable.', 422);
                stage = fs.mkdtempSync(path.join(dir, '.publish-'));
                const source = path.join(stage, entry.fileName);
                fs.writeFileSync(source, image.bytes);
                return { entry, input: `${image.type}:${source}[0]` };
            });
            if (prepared.reviewed) return prepared.reviewed;
            const full = `${id}.jpg`;
            const preview = `${id}_preview.webp`;
            const args = ['-limit', 'thread', '2', '-limit', 'memory', '256MiB', '-limit', 'map', '512MiB',
                '-limit', 'disk', '1GiB', prepared.input, '-auto-orient', '-strip'];
            await convert([...args, '-quality', '92', path.join(stage, full)]);
            await convert([...args, '-resize', '900x900>', '-quality', '82', path.join(stage, preview)]);
            return locked(() => {
                const entries = list();
                const entry = pending(entries, id);
                if (JSON.stringify(entry) !== JSON.stringify(prepared.entry)) {
                    throw new AuditError('That submission changed during review. Refresh and try again.', 409);
                }
                if (!alreadyPublished(entry)) gallery.publish({
                    id, title: entry.title, photographer: entry.photographer,
                    full: `/gallery/images/${full}`, preview: `/gallery/images/${preview}`,
                    submittedAt: entry.submittedAt, approvedAt: new Date().toISOString(),
                }, stage);
                return complete(entries, entry);
            });
        } finally {
            if (stage) {
                try { fs.rmSync(stage, { recursive: true, force: true }); }
                catch (error) { console.error('Could not clean up staged gallery images:', error); }
            }
        }
    }

    function reject(id) {
        return locked(() => {
            const entries = list();
            const entry = pending(entries, id);
            const photo = gallery.list().find(photo => photo.id === id);
            complete(entries, entry);
            if (photo && samePhoto(photo, entry)) throw new AuditError('That photo has already been published.', 409);
            return entry;
        });
    }

    function enqueue({ title, photographer, originalName, imageExtension, submittedBy, submittedByTag, accountId, bytes }) {
        const ext = imageExtension ?? path.extname(originalName || '').toLowerCase();
        validateImage(bytes, ext);
        if (bytes.length > maxBytes) throw new AuditError('Please submit a valid photo under 8MB.', 422);
        return locked(() => {
            const entries = list();
            if (accountId !== undefined && entries.filter(entry => entry?.accountId === accountId).length >= maxPendingPerAccount) {
                throw new AuditError('You already have 10 photos awaiting review. Try again after one is reviewed.', 429);
            }
            const highest = [...gallery.list(), ...entries].reduce((max, photo) => {
                const number = Number(/^img_(\d+)_/i.exec(photo?.id)?.[1]);
                return Number.isSafeInteger(number) && number < Number.MAX_SAFE_INTEGER ? Math.max(max, number) : max;
            }, 0);
            const id = `img_${String(highest + 1).padStart(4, '0')}_${randomBytes(6).toString('hex').toUpperCase()}`;
            const fileName = id + (ext === '.jpeg' ? '.jpg' : ext);
            const file = path.join(dir, fileName);
            const entry = { id, fileName, title, photographer, originalName, submittedBy, submittedByTag, accountId,
                submittedAt: new Date().toISOString() };
            fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
            try { save([...entries, entry]); }
            catch (error) { fs.rmSync(file, { force: true }); throw error; }
            return entry;
        });
    }

    return { list, enqueue, approve, reject, image: id => readImage(dir, list().find(entry => entry?.id === id)) };
}

module.exports = { openAudit, AuditError, prepareWebsitePhoto, prepareOfficerPortrait };
