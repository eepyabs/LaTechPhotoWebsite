const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const openSignups = require('./signup-store');

const defaultDir = path.join(os.homedir(), '.local', 'share', 'latech-photo-gallery');
const scryptParams = { N: 1 << 15, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 };
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
// Whole-IP budget so guessing across many usernames is also bounded.
// Sized generously because campus NAT puts many members behind one IP.
const GLOBAL_ATTEMPT_WINDOW_MS = 60 * 60 * 1000;
const GLOBAL_MAX_ATTEMPTS = 30;
const loginPattern = /^[a-z0-9_.-]{3,32}$/;

class AuthError extends Error {
    constructor(message, status) { super(message); this.name = 'AuthError'; this.status = status; }
}

function normalizeLogin(value) {
    const login = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!loginPattern.test(login)) throw new AuthError('Login must be 3 to 32 characters using only letters, numbers, dot, dash, or underscore', 400);
    return login;
}

// NIST SP 800-63B: length beats composition rules; cap length to bound hashing cost.
function checkPassword(password) {
    if (typeof password !== 'string' || password.length < 10 || password.length > 256) {
        throw new AuthError('Password must be 10 to 256 characters', 400);
    }
    return password.normalize('NFKC');
}

// Format: scrypt$N$r$p$salt_hex$hash_hex — parameters travel with the hash so
// future cost increases can be detected and applied on next successful login.
// Tests may pass cheaper params via the final argument; stored hashes always
// rederive their own cost from the format string.
function hashPassword(password, current = scryptParams) {
    const salt = crypto.randomBytes(16);
    const { N, r, p, keylen, maxmem } = current;
    const hash = crypto.scryptSync(password, salt, keylen, { N, r, p, maxmem });
    return `scrypt$${N}$${r}$${p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

// Tests may pass cheaper current params so rehash detection is provable:
// needsRehash means "stored cost differs from the cost we want today".
function verifyPassword(password, stored, current = scryptParams) {
    try {
        const [scheme, N, r, p, saltHex, hashHex] = String(stored).split('$');
        if (scheme !== 'scrypt') return { ok: false };
        const params = { N: Number(N), r: Number(r), p: Number(p) };
        if (!Number.isInteger(params.N) || !Number.isInteger(params.r) || !Number.isInteger(params.p)) return { ok: false };
        const expected = Buffer.from(hashHex, 'hex');
        const maxmem = Math.max(current.maxmem, 128 * params.N * params.r);
        const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, { ...params, maxmem });
        const ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
        const needsRehash = ok && (params.N !== current.N || params.r !== current.r || params.p !== current.p);
        return { ok, needsRehash };
    } catch {
        return { ok: false };
    }
}

// Unknown logins still pay the hashing cost so timing cannot reveal accounts.
const dummyHash = hashPassword('timing-equalizer-placeholder');

function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }

function publicUser(row) {
    const user = { id: row.id, login: row.login, role: row.role, status: row.status, createdAt: row.createdAt };
    if (row.lastLoginAt) user.lastLoginAt = row.lastLoginAt;
    return user;
}

function openAuth({ dataDir = process.env.GALLERY_DATA_DIR || defaultDir, scrypt = scryptParams } = {}) {
    if (!path.isAbsolute(dataDir)) throw new Error('GALLERY_DATA_DIR must be an absolute path');
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    dataDir = fs.realpathSync(dataDir);
    const db = new DatabaseSync(path.join(dataDir, 'auth.sqlite'), { timeout: 30000 });
    let signups;
    try {
        db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY, login TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
                status TEXT NOT NULL CHECK(status IN ('active', 'disabled')),
                createdAt TEXT NOT NULL, lastLoginAt TEXT
            ) STRICT;
            CREATE TABLE IF NOT EXISTS sessions (
                id_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL
            ) STRICT;
            CREATE TABLE IF NOT EXISTS login_attempts (key TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
            CREATE INDEX IF NOT EXISTS attempts_key ON login_attempts(key);`);
        signups = openSignups(db, { AuthError, normalizeLogin, checkPassword, hashPassword: password => hashPassword(password, scrypt) });
    } catch (error) {
        db.close();
        throw error;
    }

    const q = {
        insertUser: db.prepare('INSERT INTO users (login, password_hash, role, status, createdAt) VALUES (?, ?, ?, ?, ?)'),
        userByLogin: db.prepare('SELECT * FROM users WHERE login = ?'),
        userById: db.prepare('SELECT * FROM users WHERE id = ?'),
        users: db.prepare('SELECT id, login, role, status, createdAt, lastLoginAt FROM users ORDER BY login'),
        setHash: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
        setRole: db.prepare('UPDATE users SET role = ? WHERE id = ?'),
        setStatus: db.prepare('UPDATE users SET status = ? WHERE id = ?'),
        touchLogin: db.prepare('UPDATE users SET lastLoginAt = ? WHERE id = ?'),
        deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
        activeAdmins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'"),
        insertSession: db.prepare('INSERT INTO sessions (id_hash, user_id, createdAt, expiresAt) VALUES (?, ?, ?, ?)'),
        session: db.prepare(`SELECT s.expiresAt, u.id, u.login, u.role, u.status FROM sessions s
            JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`),
        dropSession: db.prepare('DELETE FROM sessions WHERE id_hash = ?'),
        dropUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
        pruneAttempts: db.prepare('DELETE FROM login_attempts WHERE key = ? AND at < ?'),
        attemptsLeft: db.prepare('SELECT MIN(at) AS first_at, COUNT(*) AS n FROM login_attempts WHERE key = ? AND at >= ?'),
        recordAttempt: db.prepare('INSERT INTO login_attempts (key, at) VALUES (?, ?)'),
        clearAttempts: db.prepare('DELETE FROM login_attempts WHERE key = ?'),
    };

    function mustExist(id) {
        const num = Number(id);
        const row = Number.isInteger(num) && num > 0 ? q.userById.get(num) : undefined;
        if (!row) throw new AuthError(`No such account: ${id}`, 404);
        return row;
    }

    function guardedDemotion(row, losingAdmin) {
        if (!losingAdmin) return;
        const admins = q.activeAdmins.get().n;
        if (row.role === 'admin' && row.status === 'active' && admins <= 1) {
            throw new AuthError('The last active admin cannot give up admin access', 409);
        }
    }

    return {
        dataDir,
        signups,
        countAdmins: () => q.activeAdmins.get().n,
        listUsers: () => q.users.all().map(publicUser),
        getUserByLogin: login => {
            try { const row = q.userByLogin.get(normalizeLogin(login)); return row ? publicUser(row) : null; }
            catch { return null; }
        },

        createUser({ login, password, role = 'member', status = 'active' }) {
            login = normalizeLogin(login);
            password = checkPassword(password);
            if (role !== 'admin' && role !== 'member') throw new AuthError('Role must be admin or member', 400);
            if (status !== 'active' && status !== 'disabled') throw new AuthError('Status must be active or disabled', 400);
            try {
                q.insertUser.run(login, hashPassword(password, scrypt), role, status, new Date().toISOString());
            } catch (error) {
                if (String(error.message).includes('UNIQUE constraint failed: users.login')) {
                    throw new AuthError(`Login already exists: ${login}`, 409);
                }
                throw error;
            }
            return publicUser(q.userByLogin.get(login));
        },

        authenticate({ login, password, ip = '' }) {
            let normalized = null;
            try { normalized = normalizeLogin(login); } catch { /* treated as a failed login below */ }
            const key = `${normalized ?? '-'}|${ip}`;
            const globalKey = `*|${ip}`;
            const now = Date.now();
            // Per-login+IP stops targeted guessing; the per-IP total stops an
            // attacker spreading the same guessing over many usernames.
            const block = [key, globalKey].map(k => {
                q.pruneAttempts.run(k, now - (k === globalKey ? GLOBAL_ATTEMPT_WINDOW_MS : ATTEMPT_WINDOW_MS));
                const limit = k === globalKey ? GLOBAL_MAX_ATTEMPTS : MAX_ATTEMPTS;
                const window = k === globalKey ? GLOBAL_ATTEMPT_WINDOW_MS : ATTEMPT_WINDOW_MS;
                const attempts = q.attemptsLeft.get(k, now - window);
                return attempts.n >= limit ? attempts.first_at + window - now : 0;
            }).filter(ms => ms > 0);
            if (block.length) {
                return { ok: false, reason: 'throttled', retryAfterMs: Math.max(...block) };
            }
            const user = normalized ? q.userByLogin.get(normalized) : undefined;
            const candidate = typeof password === 'string' ? password.normalize('NFKC') : '';
            const verified = verifyPassword(candidate, user ? user.password_hash : dummyHash, scrypt);
            if (!user || !verified.ok) {
                q.recordAttempt.run(key, now);
                q.recordAttempt.run(globalKey, now);
                return { ok: false, reason: 'bad_login' };
            }
            if (verified.needsRehash) q.setHash.run(hashPassword(candidate, scrypt), user.id);
            q.clearAttempts.run(key);
            if (user.status !== 'active') return { ok: false, reason: 'disabled' };
            q.touchLogin.run(new Date().toISOString(), user.id);
            return { ok: true, user: publicUser(user) };
        },

        createSession(userId) {
            const token = crypto.randomBytes(32).toString('base64url');
            const now = Date.now();
            q.insertSession.run(tokenHash(token), userId, now, now + SESSION_MS);
            return token;
        },

        validateSession(token) {
            if (typeof token !== 'string' || token.length < 32) return null;
            const hash = tokenHash(token);
            const row = q.session.get(hash);
            if (!row) return null;
            const now = Date.now();
            if (row.expiresAt <= now || row.status !== 'active') { q.dropSession.run(hash); return null; }
            // Sliding expiry, but only write when half the remaining life is gone.
            if (row.expiresAt - now < SESSION_MS / 2) { q.dropSession.run(hash); q.insertSession.run(hash, row.id, now, now + SESSION_MS); }
            return { user: { id: row.id, login: row.login, role: row.role } };
        },

        destroySession(token) { if (typeof token === 'string') q.dropSession.run(tokenHash(token)); },
        destroyUserSessions: userId => { q.dropUserSessions.run(Number(userId)); },

        setPassword(id, password) {
            const row = mustExist(id);
            q.setHash.run(hashPassword(checkPassword(password), scrypt), row.id);
            q.dropUserSessions.run(row.id);
        },
        setRole(id, role, actorId = null) {
            const row = mustExist(id);
            if (role !== 'admin' && role !== 'member') throw new AuthError('Role must be admin or member', 400);
            guardedDemotion(row, role === 'member');
            q.setRole.run(role, row.id);
            if (role === 'member') q.dropUserSessions.run(row.id);
            return publicUser(q.userById.get(row.id));
        },
        setStatus(id, status, actorId = null) {
            const row = mustExist(id);
            if (status !== 'active' && status !== 'disabled') throw new AuthError('Status must be active or disabled', 400);
            if (status === 'disabled') {
                guardedDemotion(row, true);
                if (row.id === Number(actorId)) throw new AuthError('You cannot disable your own account', 409);
            }
            q.setStatus.run(status, row.id);
            if (status === 'disabled') q.dropUserSessions.run(row.id);
            return publicUser(q.userById.get(row.id));
        },
        deleteUser(id, actorId = null) {
            const row = mustExist(id);
            if (row.id === Number(actorId)) throw new AuthError('You cannot delete your own account', 409);
            guardedDemotion(row, true);
            q.deleteUser.run(row.id);
        },

        close: () => db.close(),
    };
}

module.exports = { openAuth, AuthError, hashPassword, verifyPassword, checkPassword, normalizeLogin, SESSION_MS };

if (require.main === module) {
    const store = openAuth();
    try { console.log(`Auth ready: ${store.listUsers().length} accounts in ${store.dataDir}`); }
    finally { store.close(); }
}
