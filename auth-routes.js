const express = require('express');
const { AuthError, SESSION_MS } = require('./auth-store');
const eventRoutes = require('./events-routes');
const auditRoutes = require('./audit-routes');
const submissionRoutes = require('./submission-routes');
const officerRoutes = require('./officers-routes');
const signupConnection = require('./signup-connection');

const COOKIE = 'lp_session';

function parseCookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
}

function requireAuth(auth) {
    return (req, res, next) => {
        const token = parseCookies(req)[COOKIE];
        const result = token ? auth.validateSession(token) : null;
        if (!result) return res.status(401).json({ error: 'authentication_required' });
        req.user = result.user;
        next();
    };
}

function requireAdmin(req, res, next) {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'admin_required' });
    next();
}

// SameSite=Lax already blocks cross-site cookie sends on POST; requiring a
// fetch-set header adds a second independent CSRF check for state changes.
function csrfGuard(req, res, next) {
    if (req.get('x-requested-with') !== 'fetch') return res.status(403).json({ error: 'csrf' });
    next();
}

function sendError(res, error) {
    const status = error instanceof AuthError ? error.status : 500;
    res.status(status).json({ error: status === 500 ? 'server_error' : error.message });
}

module.exports = function authRoutes(auth, { events, audit, officers, allowInsecureSignup = false, secureCookies = process.env.NODE_ENV === 'production' } = {}) {
    const router = express.Router();
    const json = express.json({ limit: '16kb' });
    const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: secureCookies, path: '/' };
    const authenticated = requireAuth(auth);

    router.post('/api/auth/login', json, csrfGuard, (req, res) => {
        const result = auth.authenticate({ login: req.body?.login, password: req.body?.password, ip: req.ip });
        if (!result.ok) {
            if (result.reason === 'throttled') {
                res.set('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
                return res.status(429).json({ error: 'too_many_attempts' });
            }
            const status = result.reason === 'disabled' ? 403 : 401;
            return res.status(status).json({ error: result.reason });
        }
        const token = auth.createSession(result.user.id);
        res.cookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS });
        res.json({ user: result.user });
    });

    router.post('/api/auth/logout', csrfGuard, (req, res) => {
        auth.destroySession(parseCookies(req)[COOKIE]);
        res.clearCookie(COOKIE, cookieOptions);
        res.sendStatus(204);
    });

    router.get('/api/auth/me', (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    }, authenticated, (req, res) => res.json({ user: req.user }));

    const admin = [authenticated, requireAdmin];
    router.get('/api/admin/users', admin, (req, res) => res.json({ users: auth.listUsers() }));

    router.post('/api/admin/users', admin, json, csrfGuard, (req, res) => {
        try { res.status(201).json(auth.createUser(req.body ?? {})); }
        catch (error) { sendError(res, error); }
    });

    // The user id comes from our own list endpoint; still reject anything not numeric up front.
    const numericId = (req, res, next) => /^\d+$/.test(req.params.id) ? next() : res.status(404).json({ error: 'not_found' });
    const mutate = [numericId, ...admin, json, csrfGuard];
    const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

    function requireSignupHttps(req, res, next) {
        const connection = signupConnection(req);
        if (!connection.secure && !allowInsecureSignup) return res.status(403).json({ error: 'https_required' });
        req.signupIp = connection.ip;
        next();
    }

    function limitSignup(req, res, next) {
        try {
            const retryMs = auth.signups.takeAttempt(req.signupIp);
            if (!retryMs) return next();
            res.set('Retry-After', String(Math.ceil(retryMs / 1000)));
            res.status(429).json({ error: 'too_many_attempts' });
        } catch (error) { sendError(res, error); }
    }

    router.post('/api/auth/signup', noStore, csrfGuard, requireSignupHttps, limitSignup, json, (req, res) => {
        try { auth.signups.submit(req.body ?? {}); res.status(202).json({ status: 'pending' }); }
        catch (error) { sendError(res, error); }
    });

    router.get('/api/admin/signups', noStore, requireSignupHttps, admin, (req, res) => res.json(auth.signups.list()));
    router.delete('/api/admin/signups/:id/student-id', noStore, requireSignupHttps, mutate, (req, res) => {
        try { auth.signups.clearStudentId(Number(req.params.id)); res.sendStatus(204); }
        catch (error) { sendError(res, error); }
    });
    router.patch('/api/admin/signups/:id', noStore, requireSignupHttps, mutate, (req, res) => {
        try { res.json(auth.signups.review(Number(req.params.id), req.body?.decision, req.user.login)); }
        catch (error) { sendError(res, error); }
    });

    router.post('/api/admin/users/:id/password', mutate, (req, res) => {
        try { auth.setPassword(req.params.id, req.body?.password); res.sendStatus(204); }
        catch (error) { sendError(res, error); }
    });

    router.patch('/api/admin/users/:id', mutate, (req, res) => {
        try {
            const { role, status } = req.body ?? {};
            let user;
            if (role !== undefined && status !== undefined) throw new AuthError('Send one of role or status, not both', 400);
            if (role !== undefined) user = auth.setRole(req.params.id, role, req.user.id);
            else if (status !== undefined) user = auth.setStatus(req.params.id, status, req.user.id);
            else throw new AuthError('Body must contain role or status', 400);
            res.json(user);
        } catch (error) { sendError(res, error); }
    });

    router.delete('/api/admin/users/:id', mutate, (req, res) => {
        try { auth.deleteUser(req.params.id, req.user.id); res.sendStatus(204); }
        catch (error) { sendError(res, error); }
    });

    if (events) router.use(eventRoutes(events, { admin, csrfGuard, json }));
    if (officers) router.use(officerRoutes(officers, { admin, csrfGuard, json }));
    if (audit) {
        router.use(auditRoutes(audit, { admin, csrfGuard }));
        router.use(submissionRoutes(audit, { authenticated, csrfGuard }));
    }
    router.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));
    router.use((error, req, res, next) => {
        if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: 'invalid_json' });
        next(error);
    });
    return router;
};
