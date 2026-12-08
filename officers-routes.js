const express = require('express');
const { AuditError, prepareOfficerPortrait } = require('./audit-store');
const { OfficerError } = require('./officers-store');

const limit = 8 * 1024 * 1024;
const sizeMessage = 'Choose a portrait no larger than 8 MB.';

function text(form, key, max, required = true) {
    const values = form.getAll(key);
    const value = values[0];
    if (values.length > 1 || (values.length && typeof value !== 'string')) throw new OfficerError(`Invalid ${key}.`, 400);
    const cleaned = (value ?? '').trim();
    if ((required && !cleaned) || cleaned.length > max) {
        throw new OfficerError(`Enter ${required ? 'a ' : 'an optional '}${key} of up to ${max} characters.`, 400);
    }
    return cleaned;
}

module.exports = function officerRoutes(officers, { admin, csrfGuard, json }) {
    const router = express.Router();
    const base = '/api/admin/officers';
    router.use(base, (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    }, ...admin);

    const multipart = express.raw({ type: 'multipart/form-data', limit: limit + 16 * 1024, inflate: false });
    const parse = async (req, res, next) => {
        try {
            if (!req.is('multipart/form-data')) throw new OfficerError('Use the officer profile form to save changes.', 415);
            let data;
            try { data = await new Response(req.body, { headers: { 'content-type': req.get('content-type') } }).formData(); }
            catch { throw new OfficerError('Could not read the officer profile form.', 400); }
            const profile = { name: text(data, 'name', 100), role: text(data, 'role', 100), bio: text(data, 'bio', 1000, false) };
            const remove = text(data, 'removePortrait', 5, false);
            if (remove && remove !== 'true') throw new OfficerError('Invalid portrait option.', 400);
            profile.removePortrait = remove === 'true';
            const files = data.getAll('portrait');
            if (files.length > 1 || files.some(file => !(file instanceof File))) throw new OfficerError('Choose one portrait.', 400);
            const [file] = files;
            // A native form can send an empty file part when no file was selected.
            if (file && (file.name || file.size)) {
                if (profile.removePortrait) throw new OfficerError('Choose a replacement or remove the portrait, not both.', 400);
                if (file.size > limit) throw new OfficerError(sizeMessage, 413);
                profile.portrait = await prepareOfficerPortrait(file.name, Buffer.from(await file.arrayBuffer()));
            }
            req.officerProfile = profile;
        } catch (error) { return next(error); }
        if (!res.destroyed) next();
    };

    router.get(base, (req, res) => res.json({ officers: officers.list() }));
    router.post(base, csrfGuard, multipart, parse, ...admin, (req, res) => {
        res.status(201).json(officers.create(req.officerProfile));
    });
    router.put(`${base}/:id`, csrfGuard, multipart, parse, ...admin, (req, res) => {
        res.json(officers.update(req.params.id, req.officerProfile));
    });
    router.post(`${base}/:id/move`, csrfGuard, json, (req, res) => {
        const direction = req.body?.direction;
        if (direction !== 'up' && direction !== 'down') throw new OfficerError('Choose up or down.', 400);
        officers.move(req.params.id, direction);
        res.status(204).end();
    });
    router.delete(`${base}/:id`, csrfGuard, (req, res) => {
        officers.remove(req.params.id);
        res.status(204).end();
    });
    router.use(base, (error, req, res, next) => {
        if (error instanceof OfficerError || error instanceof AuditError) return res.status(error.status).json({ error: error.message });
        if (error.type === 'entity.too.large') return res.status(413).json({ error: sizeMessage });
        if (error.status === 400 || error.status === 415) return res.status(error.status).json({ error: 'Could not read the officer profile request.' });
        console.error('Officer profile request failed:', error);
        res.status(500).json({ error: 'Could not save or load the officer profiles.' });
    });
    return router;
};
