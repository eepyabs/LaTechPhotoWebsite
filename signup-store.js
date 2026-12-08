const ATTEMPT_WINDOW_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 20;

// Signup requests share the auth database so an approval and its member account
// can be committed together. Pending applicants are never rows in users.
module.exports = function openSignups(db, { AuthError, normalizeLogin, checkPassword, hashPassword }) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS signup_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL, email TEXT NOT NULL, login TEXT NOT NULL,
            password_hash TEXT,
            status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'declined')),
            createdAt TEXT NOT NULL, reviewedAt TEXT, reviewedBy TEXT,
            user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS signup_open_email ON signup_requests(email)
            WHERE status = 'pending' OR user_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS signup_pending_login ON signup_requests(login) WHERE status = 'pending';
        CREATE TABLE IF NOT EXISTS signup_attempts (client TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
        CREATE INDEX IF NOT EXISTS signup_attempts_client ON signup_attempts(client, at);
        CREATE INDEX IF NOT EXISTS signup_attempts_age ON signup_attempts(at);
    `);
    // Existing requests predate this field. Leave them intact and mark the ID as missing.
    transaction(() => {
        if (!db.prepare('PRAGMA table_info(signup_requests)').all().some(column => column.name === 'student_id')) {
            db.exec(`ALTER TABLE signup_requests ADD COLUMN student_id TEXT
                CHECK (student_id IS NULL OR (length(student_id) = 8 AND student_id NOT GLOB '*[^0-9]*'))`);
        }
    });
    const fields = 'id, name, email, login, status, createdAt, reviewedAt, reviewedBy';
    const q = {
        pending: db.prepare(`SELECT id, name, email, login, status, createdAt, student_id AS studentId FROM signup_requests
            WHERE status = 'pending' ORDER BY id`),
        recent: db.prepare(`SELECT ${fields} FROM signup_requests WHERE status != 'pending'
            ORDER BY reviewedAt DESC, id DESC LIMIT 50`),
        roster: db.prepare(`SELECT id, name, email, student_id AS studentId FROM signup_requests
            WHERE status = 'approved' AND student_id IS NOT NULL ORDER BY id`),
        clearStudentId: db.prepare(`UPDATE signup_requests SET student_id = NULL
            WHERE id = ? AND status = 'approved' AND student_id IS NOT NULL`),
        get: db.prepare(`SELECT ${fields} FROM signup_requests WHERE id = ?`),
        email: db.prepare(`SELECT 1 FROM signup_requests WHERE email = ? AND (status = 'pending' OR user_id IS NOT NULL)`),
        login: db.prepare(`SELECT 1 FROM users WHERE login = ? UNION ALL
            SELECT 1 FROM signup_requests WHERE login = ? AND status = 'pending' LIMIT 1`),
        user: db.prepare('SELECT 1 FROM users WHERE login = ?'),
        submit: db.prepare(`INSERT INTO signup_requests (name, email, login, password_hash, student_id, status, createdAt)
            VALUES (?, ?, ?, ?, ?, 'pending', ?)`),
        approve: db.prepare(`INSERT INTO users (login, password_hash, role, status, createdAt)
            SELECT login, password_hash, 'member', 'active', ? FROM signup_requests WHERE id = ?`),
        review: db.prepare(`UPDATE signup_requests SET status = ?, reviewedAt = ?, reviewedBy = ?,
            user_id = ?, password_hash = NULL,
            student_id = CASE WHEN ? = 'approved' THEN student_id ELSE NULL END WHERE id = ?`),
        pruneAttempts: db.prepare('DELETE FROM signup_attempts WHERE at <= ?'),
        attempts: db.prepare('SELECT COUNT(*) AS n, MIN(at) AS firstAt FROM signup_attempts WHERE client = ?'),
        recordAttempt: db.prepare('INSERT INTO signup_attempts (client, at) VALUES (?, ?)'),
    };

    function transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const result = fn();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    return {
        takeAttempt(ip) {
            // Node can report the same IPv4 peer as an IPv4-mapped IPv6 address.
            const client = (ip || 'unknown').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
            return transaction(() => {
                const now = Date.now();
                q.pruneAttempts.run(now - ATTEMPT_WINDOW_MS);
                const { n, firstAt } = q.attempts.get(client);
                if (n >= MAX_ATTEMPTS) return firstAt + ATTEMPT_WINDOW_MS - now;
                q.recordAttempt.run(client, now);
                return 0;
            });
        },
        submit({ name, email, login, password, studentId }) {
            name = typeof name === 'string' ? name.trim() : '';
            if (!name || name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name)) {
                throw new AuthError('Enter a name between 1 and 100 characters.', 400);
            }
            email = typeof email === 'string' ? email.trim().toLowerCase() : '';
            if (!/^(?=.{1,64}@)[a-z0-9_%-]+(?:\.[a-z0-9_%-]+)*@latech\.edu$/.test(email)) {
                throw new AuthError('Enter your Louisiana Tech email address ending in @latech.edu.', 400);
            }
            if (typeof studentId !== 'string' || studentId.length !== 8 || /[^0-9]/.test(studentId)) {
                throw new AuthError('Enter your Louisiana Tech student ID as exactly 8 digits.', 400);
            }
            login = normalizeLogin(login);
            password = checkPassword(password);
            return transaction(() => {
                // Return the same result for a duplicate email without replacing its request.
                if (q.email.get(email)) return;
                if (q.login.get(login, login)) throw new AuthError('This username is unavailable. Choose another one.', 409);
                q.submit.run(name, email, login, hashPassword(password), studentId, new Date().toISOString());
            });
        },
        list: () => ({ pending: q.pending.all(), recent: q.recent.all(), roster: q.roster.all() }),
        clearStudentId(id) {
            if (!q.clearStudentId.run(id).changes) throw new AuthError('No retained student ID found for this request.', 404);
        },
        review(id, decision, reviewer) {
            if (decision !== 'approve' && decision !== 'decline') throw new AuthError('Choose Approve or Decline.', 400);
            return transaction(() => {
                const row = q.get.get(id);
                if (!row) throw new AuthError('Signup request not found.', 404);
                if (row.status !== 'pending') throw new AuthError('This signup request was already reviewed.', 409);
                let userId = null;
                const now = new Date().toISOString();
                if (decision === 'approve') {
                    if (q.user.get(row.login)) throw new AuthError('That username now belongs to an existing account. Decline the request and ask the applicant to use another username.', 409);
                    userId = q.approve.run(now, id).lastInsertRowid;
                }
                const status = decision === 'approve' ? 'approved' : 'declined';
                q.review.run(status, now, reviewer, userId, status, id);
                return q.get.get(id);
            });
        },
    };
};