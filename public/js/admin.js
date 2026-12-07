(function () {
    // All state changes go through fetch with this header set; the server
    // refuses POST/PATCH/DELETE without it, which a cross-site form cannot do.
    async function api(path, opts = {}) {
        const response = await fetch(path, {
            method: opts.method,
            headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
            credentials: 'same-origin',
            body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        });
        if (response.status === 204) return null;
        const body = await response.json().catch(() => null);
        if (!response.ok) {
            const error = new Error(body && body.error ? body.error : `HTTP ${response.status}`);
            error.status = response.status;
            throw error;
        }
        return body;
    }

    const loginView = document.getElementById('login-view');
    const panelView = document.getElementById('panel-view');
    const loginForm = document.getElementById('login-form');
    const newAccountForm = document.getElementById('new-account-form');
    const usersBody = document.getElementById('users-body');
    const sessionLine = document.getElementById('session');
    const loginStatus = document.getElementById('login-status');
    const panelStatus = document.getElementById('panel-status');
    const eventForm = document.getElementById('event-form');
    const eventList = document.getElementById('admin-event-list');
    const eventStatus = document.getElementById('event-status');
    const newEventButton = document.getElementById('new-event-btn');
    const saveEventButton = document.getElementById('save-event-btn');
    const eventFields = ['title', 'startsLocal', 'endsLocal', 'location', 'description'];
    const eventDate = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short',
    });
    let me = null;
    let editingEventId = null;
    let eventBusy = false;
    let eventView = 0;

    function setStatus(el, message, isError = false) {
        el.textContent = message || '';
        if (isError) el.dataset.error = 'true'; else delete el.dataset.error;
    }

    function friendly(error) {
        const known = {
            bad_login: 'Wrong login or password.',
            disabled: 'This account is disabled. Ask an admin to re-enable it.',
            throttled: 'Too many attempts. Wait a few minutes and try again.',
            too_many_attempts: 'Too many attempts. Wait a few minutes and try again.',
            csrf: 'Session check failed; reload the page.',
        };
        return known[error.message] || error.message;
    }

    function show(view) {
        loginView.hidden = view !== 'login';
        panelView.hidden = view !== 'panel';
        sessionLine.hidden = !me;
        if (me) sessionLine.textContent = `${me.login} (${me.role})`;
        if (view === 'panel') {
            loadEvents();
        } else {
            eventView++;
            closeEventForm();
            eventList.replaceChildren();
            setStatus(eventStatus, '');
        }
    }

    function closeEventForm() {
        editingEventId = null;
        eventForm.reset();
        eventForm.hidden = true;
    }

    function openEventForm(event) {
        if (eventBusy) return;
        eventForm.reset();
        editingEventId = event?.id ?? null;
        document.getElementById('event-form-heading').textContent = event ? 'Edit event' : 'New event';
        saveEventButton.textContent = event ? 'Save changes' : 'Publish event';
        for (const key of eventFields) eventForm.elements.namedItem(key).value = event?.[key] ?? '';
        setStatus(eventStatus, '');
        eventForm.hidden = false;
        eventForm.elements.namedItem('title').focus();
    }

    async function refreshEvents() {
        const view = eventView;
        const { events } = await api('/api/admin/events');
        if (view !== eventView) return;
        eventList.replaceChildren(...events.map(event => {
            const item = document.createElement('li');
            const title = document.createElement('h3');
            const details = document.createElement('p');
            const actions = document.createElement('div');
            const edit = document.createElement('button');
            const remove = document.createElement('button');
            title.textContent = event.title;
            details.textContent = `${eventDate.format(new Date(event.startsAt))} CT · ${event.location}`;
            actions.className = 'admin-actions';
            edit.type = remove.type = 'button';
            edit.textContent = 'Edit';
            remove.textContent = 'Delete';
            edit.addEventListener('click', () => openEventForm(event));
            remove.addEventListener('click', () => {
                if (eventBusy || !window.confirm(`Delete “${event.title}” from the public events page?`)) return;
                changeEvent(async () => {
                    await api(`/api/admin/events/${event.id}`, { method: 'DELETE' });
                    if (editingEventId === event.id) closeEventForm();
                }, 'Event deleted.');
            });
            actions.append(edit, remove);
            item.append(title, details, actions);
            return item;
        }));
        if (!events.length) {
            const empty = document.createElement('li');
            empty.textContent = 'No events have been posted yet.';
            eventList.append(empty);
        }
    }

    async function loadEvents() {
        const view = eventView;
        try { await refreshEvents(); }
        catch (error) {
            if (view === eventView) setStatus(eventStatus, `Could not load events: ${friendly(error)}`, true);
        }
    }

    async function changeEvent(operation, message) {
        if (eventBusy) return;
        eventBusy = true;
        const view = eventView;
        for (const control of eventForm.elements) control.disabled = true;
        newEventButton.disabled = true;
        setStatus(eventStatus, 'Working…');
        try {
            await operation();
            if (view !== eventView) return;
            setStatus(eventStatus, message);
            try { await refreshEvents(); }
            catch {
                if (view === eventView) setStatus(eventStatus, `${message} Reload this page to refresh the list.`, true);
            }
        } catch (error) {
            if (view !== eventView) return;
            if (error.status === 401) { me = null; show('login'); setStatus(loginStatus, 'Signed out.'); return; }
            setStatus(eventStatus, friendly(error), true);
        } finally {
            eventBusy = false;
            for (const control of eventForm.elements) control.disabled = false;
            newEventButton.disabled = false;
        }
    }

    newEventButton.addEventListener('click', () => openEventForm());
    document.getElementById('cancel-event-btn').addEventListener('click', () => {
        closeEventForm();
        newEventButton.focus();
    });
    eventForm.addEventListener('submit', event => {
        event.preventDefault();
        const id = editingEventId;
        const view = eventView;
        const body = Object.fromEntries(new FormData(eventForm));
        changeEvent(async () => {
            await api(id ? `/api/admin/events/${id}` : '/api/admin/events', { method: id ? 'PUT' : 'POST', body });
            if (view === eventView) closeEventForm();
        }, id ? 'Event updated.' : 'Event published.');
    });

    async function refresh() {
        const { users } = await api('/api/admin/users');
        usersBody.replaceChildren(...users.map(row => {
            const tr = document.createElement('tr');
            const actions = [];
            const add = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', fn); actions.push(b); };
            const isSelf = row.id === me.id;
            add(row.role === 'admin' ? 'Demote' : 'Promote', () => act(() =>
                api(`/api/admin/users/${row.id}`, { method: 'PATCH', body: { role: row.role === 'admin' ? 'member' : 'admin' } })));
            add(row.status === 'active' ? 'Disable' : 'Enable', () => act(() =>
                api(`/api/admin/users/${row.id}`, { method: 'PATCH', body: { status: row.status === 'active' ? 'disabled' : 'active' } })));
            add('Reset', async () => {
                const password = window.prompt(`New password for ${row.login} (10+ characters):`);
                if (password === null) return;
                await act(() => api(`/api/admin/users/${row.id}/password`, { method: 'POST', body: { password } }));
            });
            if (!isSelf) add('Delete', () => {
                if (window.confirm(`Delete account ${row.login}? This cannot be undone.`)) {
                    act(() => api(`/api/admin/users/${row.id}`, { method: 'DELETE' }));
                }
            });
            const cells = [
                [row.login + (isSelf ? ' (you)' : '')],
                [row.role],
                [row.status],
                [row.lastLoginAt ? new Date(row.lastLoginAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never'],
            ];
            for (const [text] of cells) { const td = document.createElement('td'); td.textContent = text; tr.append(td); }
            const statusCell = tr.children[2];
            statusCell.classList.add('tag');
            if (row.status === 'disabled') statusCell.classList.add('tag-disabled');
            const td = document.createElement('td');
            const wrap = document.createElement('div');
            wrap.className = 'admin-actions';
            wrap.append(...actions);
            td.append(wrap);
            tr.append(td);
            return tr;
        }));
    }

    async function act(fn) {
        setStatus(panelStatus, 'Working…');
        try { await fn(); await refresh(); setStatus(panelStatus, 'Saved.'); }
        catch (error) {
            if (error.status === 401) { me = null; show('login'); setStatus(loginStatus, 'Signed out.'); return; }
            setStatus(panelStatus, friendly(error), true);
        }
    }

    loginForm.addEventListener('submit', async event => {
        event.preventDefault();
        setStatus(loginStatus, 'Signing in…');
        try {
            me = (await api('/api/auth/login', {
                method: 'POST',
                body: {
                    login: document.getElementById('login-input').value,
                    password: document.getElementById('password-input').value,
                },
            })).user;
            loginForm.reset();
            setStatus(loginStatus, '');
            await refresh();
            show('panel');
        } catch (error) { setStatus(loginStatus, friendly(error), true); }
    });

    document.getElementById('logout-btn').addEventListener('click', async () => {
        try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* Cookie is cleared server-side anyway. */ }
        me = null;
        show('login');
    });

    document.getElementById('new-account-btn').addEventListener('click', () => { newAccountForm.hidden = false; });
    document.getElementById('cancel-new-btn').addEventListener('click', () => { newAccountForm.hidden = true; newAccountForm.reset(); });
    newAccountForm.addEventListener('submit', async event => {
        event.preventDefault();
        await act(async () => {
            await api('/api/admin/users', {
                method: 'POST',
                body: {
                    login: document.getElementById('new-login').value,
                    password: document.getElementById('new-password').value,
                    role: document.getElementById('new-role').value,
                },
            });
            newAccountForm.hidden = true;
            newAccountForm.reset();
        });
    });

    (async () => {
        try { me = (await api('/api/auth/me')).user; await refresh(); show('panel'); }
        catch { me = null; show('login'); }
    })();
})();
