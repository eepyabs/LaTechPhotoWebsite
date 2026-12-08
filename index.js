const express = require('express');
const path = require('node:path');
const { openGallery } = require('./gallery-store');
const { openAuth } = require('./auth-store');
const { openEvents } = require('./events-store');
const galleryRoutes = require('./gallery-data');
const authRoutes = require('./auth-routes');
const { openAudit } = require('./audit-store');

function createApp(store, auth, events, { auditDir } = {}) {
    const app = express();
    const publicDir = path.join(__dirname, 'public');
    if (auth) app.use(authRoutes(auth, { events, audit: openAudit({ gallery: store, dir: auditDir }) }));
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
    const app = createApp(store, auth, events);
    // Behind nginx or similar, req.ip otherwise reports the proxy, which would
    // pool every login attempt together. Set TRUST_PROXY=1 on proxied servers.
    if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
    const server = app.listen(process.env.PORT || 80, () => {
        console.log(`Gallery serving on port ${server.address().port} from ${store.dataDir}`);
    });
    server.on('close', () => { events.close(); auth.close(); store.close(); });
}

module.exports = { createApp };
