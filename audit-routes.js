const express = require('express');
const { AuditError } = require('./audit-store');

module.exports = function auditRoutes(audit, { admin, csrfGuard }) {
    const router = express.Router();
    const base = '/api/admin/submissions';
    router.use(base, (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    }, ...admin);

    router.get(base, (req, res) => {
        const submissions = audit.list().filter(entry => entry && typeof entry.id === 'string').map(entry => ({
            id: entry.id, title: entry.title, photographer: entry.photographer,
            submittedByTag: entry.submittedByTag, submittedAt: entry.submittedAt,
            imageUrl: `${base}/${encodeURIComponent(entry.id)}/image`,
        }));
        res.json({ submissions });
    });

    router.get(`${base}/:id/image`, (req, res) => {
        const image = audit.image(req.params.id);
        if (!image) return res.status(404).json({ error: 'The saved photo is missing or unreadable.' });
        res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'" })
            .type(`image/${image.type}`).send(image.bytes);
    });

    for (const action of ['approve', 'reject']) {
        router.post(`${base}/:id/${action}`, csrfGuard, async (req, res, next) => {
            try {
                await audit[action](req.params.id);
                res.status(204).end();
            } catch (error) { next(error); }
        });
    }

    router.use(base, (error, req, res, next) => {
        if (error instanceof AuditError) return res.status(error.status).json({ error: error.message });
        console.error('Photo audit failed:', error);
        res.status(500).json({ error: 'The photo audit queue could not be accessed.' });
    });
    return router;
};
