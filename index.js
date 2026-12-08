const express = require('express');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { openGallery } = require('./gallery-store');
const { openAuth } = require('./auth-store');
const { openEvents } = require('./events-store');
const galleryRoutes = require('./gallery-data');
const authRoutes = require('./auth-routes');
const { openAudit } = require('./audit-store');
const { openOfficers } = require('./officers-store');
const renderOfficers = require('./officers-page');
const signupConnection = require('./signup-connection');

function createApp(store, auth, events, { auditDir, officers, allowInsecureSignup = false } = {}) {
    const app = express();
    const publicDir = path.join(__dirname, 'public');
    if (auth) {
        app.get('/signup.html', (req, res) => {
            res.set('Cache-Control', 'no-store');
            if (!signupConnection(req).secure && !allowInsecureSignup) return res.redirect('https://latechphoto.club/signup.html');
            res.sendFile('signup.html', { root: publicDir });
        });
        app.use(authRoutes(auth, { events, officers, allowInsecureSignup, audit: openAudit({ gallery: store, dir: auditDir }) }));
    }
    if (officers) {
        const about = readFileSync(path.join(publicDir, 'About_Us.html'), 'utf8');
        app.get('/About_Us.html', (req, res) => {
            res.set('Cache-Control', 'no-cache').type('html')
                .send(about.replace('<!-- CLUB_OFFICERS -->', () => renderOfficers(officers.list())));
        });
        app.get('/officer-portraits/:id.webp', (req, res) => {
            const { id } = req.params;
            const bytes = /^[0-9a-f-]{36}$/.test(id) && officers.portrait(id);
            if (!bytes) return res.sendStatus(404);
            res.set({ 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' })
                .type('image/webp').send(Buffer.from(bytes));
        });
    }
    app.use(galleryRoutes(store));
    // The legacy gallery is an import source, never a public fallback.
    for (const dir of ['archive', 'assets', 'css', 'data', 'js', 'previews']) {
        app.use(`/${dir}`, express.static(path.join(publicDir, dir)));
    }
    app.get('/', (req, res) => res.sendFile('index.html', { root: publicDir }));
    app.get(/^\/([A-Za-z0-9_-]+\.html)$/, (req, res) => res.sendFile(req.params[0], { root: publicDir }));
    return app;
}

if (require.main === module) {
    const store = openGallery();
    const auth = openAuth({ dataDir: store.dataDir });
    const events = openEvents({ dataDir: store.dataDir });
    const officers = openOfficers({ dataDir: store.dataDir });
    const app = createApp(store, auth, events, { officers });
    // Behind nginx or similar, req.ip otherwise reports the proxy, which would
    // pool every login attempt together. Set TRUST_PROXY=1 on proxied servers.
    if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
    const server = app.listen(process.env.PORT || 80, () => {
        console.log(`Gallery serving on port ${server.address().port} from ${store.dataDir}`);
    });
    server.on('close', () => { officers.close(); events.close(); auth.close(); store.close(); });
}

module.exports = { createApp };
