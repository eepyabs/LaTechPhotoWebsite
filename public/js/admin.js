(function () {
    // All state changes go through fetch with this header set; the server
    // refuses POST/PATCH/DELETE without it, which a cross-site form cannot do.
    async function api(path, opts = {}) {
        const multipart = opts.body instanceof FormData;
        const response = await fetch(path, {
            method: opts.method,
            headers: { ...(!multipart && { 'content-type': 'application/json' }), 'x-requested-with': 'fetch' },
            credentials: 'same-origin',
            body: multipart || opts.body === undefined ? opts.body : JSON.stringify(opts.body),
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

    const accessView = document.getElementById('admin-access-view');
    const accessMessage = document.getElementById('admin-access-message');
    const signInLink = document.getElementById('admin-sign-in');
    const panelView = document.getElementById('panel-view');
    const newAccountForm = document.getElementById('new-account-form');
    const usersBody = document.getElementById('users-body');
    const sessionLine = document.getElementById('session');
    const repeatPattern = document.getElementById('event-frequency');
    const repeatRange = document.getElementById('event-repeat-range');
    const repeatUntil = document.getElementById('event-repeat-until');
    const eventStart = document.getElementById('event-start');
    const repeatNumber = document.getElementById('event-repeat-number');
    const repeatInterval = document.getElementById('event-repeat-interval');
    const repeatUnit = document.getElementById('event-repeat-unit');
    const repeatUnits = { daily: 'day', weekly: 'week', monthly: 'month' };
    const repeatLabels = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', biweekly: 'Every other week' };
    const panelStatus = document.getElementById('panel-status');
    const eventForm = document.getElementById('event-form');
    const eventList = document.getElementById('admin-event-list');
    const eventStatus = document.getElementById('event-status');
    const newEventButton = document.getElementById('new-event-btn');
    const saveEventButton = document.getElementById('save-event-btn');
    const eventFields = ['title', 'startsLocal', 'endsLocal', 'location', 'description', 'frequency', 'repeatUntil'];
    const eventDate = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short',
    });
    let me = null;
    let editingEventId = null;
    let eventBusy = false;
    let eventView = 0;
    const tabs = [...document.querySelectorAll('.admin-tabs [role="tab"]')];
    const audit = window.createAdminAuditView({ api, setStatus, onAccessError: handleAccessError });
    const officers = window.createAdminOfficersView({ api, setStatus, onAccessError: handleAccessError });
    const signups = window.createAdminSignupsView({ api, setStatus, onAccessError: handleAccessError, onApproved: refreshApprovedAccounts });

    async function refreshApprovedAccounts() {
        try { await refresh(); }
        catch (error) {
            if (!handleAccessError(error)) setStatus(panelStatus, 'Account approved. Reload this page to refresh the accounts list.', true);
        }
    }

    function selectTab(selected) {
        for (const tab of tabs) {
            const active = tab === selected;
            tab.setAttribute('aria-selected', String(active));
            tab.tabIndex = active ? 0 : -1;
            document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
        }
        if (selected.id === 'tab-signups') signups.load();
        if (selected.id === 'tab-events') loadEvents();
        if (selected.id === 'tab-audit') audit.load();
        if (selected.id === 'tab-officers') officers.load();
    }

    for (const [index, tab] of tabs.entries()) {
        tab.addEventListener('click', () => selectTab(tab));
        tab.addEventListener('keydown', event => {
            const next = {
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                ArrowRight: (index + 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1,
            }[event.key];
            if (!Number.isInteger(next)) return;
            event.preventDefault();
            tabs[next].focus();
            selectTab(tabs[next]);
        });
    }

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

    function show(view, message) {
        const isPanel = view === 'panel';
        accessView.hidden = isPanel;
        panelView.hidden = !isPanel;
        accessMessage.textContent = message || 'Sign in with an admin account to manage the site.';
        signInLink.hidden = Boolean(me);
        sessionLine.hidden = !me;
        if (me) sessionLine.textContent = `${me.login} (${me.role})`;
        if (isPanel) {
            selectTab(tabs.find(tab => `#${tab.getAttribute('aria-controls')}` === window.location.hash) || tabs[0]);
        } else {
            audit.clear();
            officers.clear();
            signups.clear();
            eventView++;
            closeEventForm();
            eventList.replaceChildren();
            setStatus(eventStatus, '');
        }
    }

    function syncRepeatRange() {
        const repeating = repeatPattern.value !== 'none';
        const unit = repeatUnits[repeatPattern.value];
        repeatInterval.hidden = !unit;
        repeatNumber.required = Boolean(unit);
        repeatNumber.disabled = !unit || eventBusy;
        repeatUnit.textContent = unit ? unit + (repeatNumber.valueAsNumber === 1 ? '' : 's') : '';
        repeatRange.hidden = !repeating;
        repeatUntil.required = repeating;
        repeatUntil.disabled = !repeating || eventBusy;
        repeatUntil.min = eventStart.value.slice(0, 10);
    }

    function closeEventForm() {
        editingEventId = null;
        eventForm.reset();
        syncRepeatRange();
        eventForm.hidden = true;
    }

    function openEventForm(event) {
        if (eventBusy) return;
        eventForm.reset();
        editingEventId = event?.id ?? null;
        document.getElementById('event-form-heading').textContent = event ? 'Edit event' : 'New event';
        saveEventButton.textContent = event ? 'Save changes' : 'Publish event';
        for (const key of eventFields) eventForm.elements.namedItem(key).value = event?.[key] ?? (key === 'frequency' ? 'none' : '');
        if (event?.frequency === 'weekly' && event.repeatInterval === 2) repeatPattern.value = 'biweekly';
        repeatNumber.value = event?.repeatInterval ?? 1;
        syncRepeatRange();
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
            const interval = event.repeatInterval;
            const label = event.frequency === 'weekly' && interval === 2 ? 'Every other week'
                : interval > 1 && repeatUnits[event.frequency] ? `Every ${interval} ${repeatUnits[event.frequency]}s`
                : repeatLabels[event.frequency];
            const repeat = event.repeatUntil ? ` · ${label} through ${event.repeatUntil}` : '';
            details.textContent = `${eventDate.format(new Date(event.startsAt))} CT · ${event.location}${repeat}`;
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
            if (handleAccessError(error)) return;
            setStatus(eventStatus, friendly(error), true);
        } finally {
            eventBusy = false;
            for (const control of eventForm.elements) control.disabled = false;
            syncRepeatRange();
            newEventButton.disabled = false;
        }
    }

    repeatPattern.addEventListener('change', () => {
        repeatNumber.value = repeatPattern.value === 'biweekly' ? 2 : 1;
        syncRepeatRange();
    });
    repeatNumber.addEventListener('input', syncRepeatRange);
    eventStart.addEventListener('change', syncRepeatRange);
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
        if (!repeatNumber.disabled) body.repeatInterval = repeatNumber.valueAsNumber;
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
            if (handleAccessError(error)) return;
            setStatus(panelStatus, friendly(error), true);
        }
    }

    function handleAccessError(error) {
        if (error.status === 401) {
            me = null;
            show('access', 'Sign in with an admin account to manage the site.');
        } else if (error.message === 'admin_required') {
            if (me) me.role = 'member';
            show('access', 'This page is for administrators.');
        } else return false;
        return true;
    }

    document.getElementById('logout-btn').addEventListener('click', async () => {
        try {
            await api('/api/auth/logout', { method: 'POST' });
            window.location.replace('/login.html');
        } catch (error) {
            const status = document.getElementById('logout-status');
            status.hidden = false;
            setStatus(status, `Could not sign out: ${friendly(error)}`, true);
        }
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
        try {
            me = (await api('/api/auth/me')).user;
            if (me.role !== 'admin') return show('access', 'This page is for administrators.');
            await refresh();
            show('panel');
        } catch (error) {
            if (!handleAccessError(error)) show('access', 'Could not load the admin panel. Try refreshing the page.');
        }
    })();
})();
