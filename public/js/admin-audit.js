(function () {
    window.createAdminAuditView = function ({ api, setStatus, onAccessError }) {
        const list = document.getElementById('audit-list');
        const status = document.getElementById('audit-status');
        const count = document.getElementById('audit-count');
        const refresh = document.getElementById('audit-refresh');
        const endpoint = '/api/admin/submissions';
        const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
        let epoch = 0;
        let busy = false;

        function element(tag, text, className) {
            const node = document.createElement(tag);
            if (text) node.textContent = text;
            if (className) node.className = className;
            return node;
        }

        function reviewCard(item) {
            const row = element('li', '', 'audit-item');
            const frame = element('div', '', 'audit-frame');
            const title = item.title || 'Untitled photo';
            const heading = element('h3', title);
            const photographer = element('p', `By ${item.photographer || 'Unknown photographer'}`);
            const submittedAt = new Date(item.submittedAt || NaN);
            const submitted = element('p', [item.submittedByTag && `Submitted by ${item.submittedByTag}`,
                Number.isFinite(+submittedAt) && date.format(submittedAt)].filter(Boolean).join(' · '), 'audit-meta');
            const info = element('div', '', 'audit-info');
            const actions = element('div', '', 'admin-row');
            const approve = element('button', 'Approve', 'button');
            const reject = element('button', 'Reject', 'button button-quiet');
            const image = element('img');
            const unavailable = element('p', 'Preview unavailable', 'audit-meta');
            unavailable.hidden = true;
            approve.type = reject.type = 'button';
            approve.setAttribute('aria-label', `Approve ${title}`);
            reject.setAttribute('aria-label', `Reject ${title}`);
            const url = `${endpoint}/${encodeURIComponent(item.id)}`;
            image.alt = `Submitted photo: ${title}`;
            image.loading = 'lazy';
            image.decoding = 'async';
            image.addEventListener('error', () => {
                image.hidden = true;
                unavailable.hidden = false;
            });
            image.src = item.imageUrl;
            frame.append(image, unavailable);
            approve.addEventListener('click', () => decide('approve', url, title));
            reject.addEventListener('click', () => {
                if (!busy && window.confirm(`Reject “${title}”? It will be removed from the queue without being published.`)) {
                    decide('reject', url, title);
                }
            });
            actions.append(approve, reject);
            info.append(heading, photographer, submitted, actions);
            row.append(frame, info);
            return row;
        }

        async function load(message = '', isError = false) {
            const view = ++epoch;
            refresh.disabled = true;
            list.setAttribute('aria-busy', 'true');
            if (!message) setStatus(status, 'Loading submissions…');
            try {
                const { submissions } = await api(endpoint);
                if (view !== epoch) return;
                list.replaceChildren(...submissions.map(reviewCard));
                count.textContent = submissions.length
                    ? `${submissions.length} pending ${submissions.length === 1 ? 'photo' : 'photos'}`
                    : 'No photos are waiting for review.';
                setStatus(status, message, isError);
            } catch (error) {
                if (view !== epoch || onAccessError(error)) return;
                count.textContent = '';
                list.replaceChildren();
                setStatus(status, `${message ? `${message} ` : ''}Could not load submissions. Try refreshing the queue.`, true);
            } finally {
                if (view === epoch) {
                    refresh.disabled = busy;
                    list.removeAttribute('aria-busy');
                }
            }
        }

        async function decide(action, url, title) {
            if (busy || list.hasAttribute('aria-busy')) return;
            busy = true;
            const view = epoch;
            const focused = list.contains(document.activeElement);
            for (const control of list.querySelectorAll('button')) control.disabled = true;
            refresh.disabled = true;
            setStatus(status, action === 'approve' ? 'Publishing photo…' : 'Rejecting photo…');
            try {
                await api(`${url}/${action}`, { method: 'POST' });
                if (view === epoch) await load(action === 'approve' ? `“${title}” was published to the gallery.` : `“${title}” was rejected.`);
            } catch (error) {
                if (view === epoch && !onAccessError(error)) {
                    if (error.status === 409) await load(error.message, true);
                    else setStatus(status, error.message, true);
                }
            } finally {
                busy = false;
                // An auth change may have cleared this view while the request ran.
                if (!list.hasAttribute('aria-busy')) {
                    refresh.disabled = false;
                    for (const control of list.querySelectorAll('button')) control.disabled = false;
                    if (focused && document.activeElement === document.body && !refresh.closest('[hidden]')) refresh.focus();
                }
            }
        }

        refresh.addEventListener('click', () => { if (!busy) load(); });
        return {
            load() { if (!busy) load(); },
            clear() {
                epoch++;
                count.textContent = '';
                setStatus(status, '');
                list.replaceChildren();
                list.removeAttribute('aria-busy');
            },
        };
    };
})();
