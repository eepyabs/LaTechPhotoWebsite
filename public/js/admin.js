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
    let me = null;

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
    }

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
