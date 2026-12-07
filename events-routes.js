const express = require('express');
const { EventError } = require('./events-store');
const eventCalendar = require('./event-calendar');

module.exports = function eventRoutes(events, { admin, csrfGuard, json }) {
    const router = express.Router();
    const notFound = res => res.status(404).json({ error: 'Event not found.' });
    const write = [...admin, csrfGuard, json];
    router.get('/api/events', (req, res) => {
        res.set('Cache-Control', 'no-cache').json({ events: events.upcoming() });
    });
    router.get('/api/events/:id.ics', (req, res) => {
        const event = events.get(req.params.id);
        if (!event) return notFound(res);
        res.set('Cache-Control', 'no-cache')
            .attachment(`latech-photo-event-${event.id}.ics`)
            .type('text/calendar')
            .send(eventCalendar(event));
    });
    router.get('/api/admin/events', admin, (req, res) => {
        res.set('Cache-Control', 'no-store').json({ events: events.all() });
    });
    router.post('/api/admin/events', write, (req, res) => {
        res.status(201).json(events.create(req.body));
    });
    router.put('/api/admin/events/:id', write, (req, res) => {
        const updated = events.update(req.params.id, req.body);
        if (!updated) return notFound(res);
        res.json(updated);
    });
    router.delete('/api/admin/events/:id', admin, csrfGuard, (req, res) => {
        if (!events.remove(req.params.id)) return notFound(res);
        res.sendStatus(204);
    });
    router.use((error, req, res, next) => {
        if (error instanceof EventError) return res.status(error.status).json({ error: error.message });
        if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Event data is too large.' });
        next(error);
    });
    return router;
};
