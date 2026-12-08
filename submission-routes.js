const express = require('express');
const { AuditError, maxPhotoBytes } = require('./audit-store');

module.exports = function submissionRoutes(audit, { authenticated, csrfGuard }) {
    const router = express.Router();
    const endpoint = '/api/account/submissions';
    const rawUpload = express.raw({ type: 'multipart/form-data', limit: maxPhotoBytes + 16 * 1024, inflate: false });

    function cleanText(form, name, max) {
        const [value, ...extra] = form.getAll(name);
        const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
        return !extra.length && text.length <= max ? text : '';
    }

    router.post(endpoint, (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    }, authenticated, csrfGuard, (req, res, next) => {
        if (!req.is('multipart/form-data')) return res.status(415).json({ error: 'Send a photo using the submission form.' });
        next();
    }, rawUpload, async (req, res, next) => {
        let form;
        try {
            form = await new Response(req.body, { headers: { 'content-type': req.get('content-type') } }).formData();
        } catch {
            return res.status(400).json({ error: 'Could not read the upload. Try selecting the photo again.' });
        }
        const title = cleanText(form, 'title', 120);
        const photographer = cleanText(form, 'photographer', 80);
        if (!title || !photographer) return res.status(400).json({ error: 'Enter a title (up to 120 characters) and photographer credit (up to 80 characters).' });
        const photos = form.getAll('photo');
        const [photo] = photos;
        if (photos.length !== 1 || !(photo instanceof File) || !photo.size || photo.name.length > 255) {
            return res.status(400).json({ error: 'Choose one photo with a filename of up to 255 characters.' });
        }
        if (photo.size > maxPhotoBytes) return res.status(413).json({ error: 'Choose a photo no larger than 8 MB.' });
        try {
            req.photoUpload = { title, photographer, originalName: photo.name, bytes: Buffer.from(await photo.arrayBuffer()) };
        } catch (error) { return next(error); }
        next();
    }, authenticated, (req, res) => {
        // Recheck the session after receiving the body; attribution must come from it, never the form.
        const { id } = audit.enqueue({ ...req.photoUpload, accountId: req.user.id, submittedByTag: req.user.login });
        res.status(201).json({ id });
    });

    router.use(endpoint, (error, req, res, next) => {
        if (error instanceof AuditError) return res.status(error.status).json({ error: error.message });
        if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Choose a photo no larger than 8 MB.' });
        if (error.status === 415) return res.status(415).json({ error: 'Unsupported upload encoding.' });
        if (error.status === 400) return res.status(400).json({ error: 'The upload was incomplete. Try again.' });
        console.error('Account photo submission failed:', error);
        res.status(500).json({ error: 'Could not save the photo. Try again.' });
    });
    return router;
};
