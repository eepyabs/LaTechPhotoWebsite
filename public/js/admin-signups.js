window.createAdminSignupsView = ({ api, setStatus, onAccessError, onApproved }) => {
    const pendingList = document.getElementById('pending-signups');
    const recentList = document.getElementById('reviewed-signups');
    const rosterList = document.getElementById('signup-roster');
    const refresh = document.getElementById('refresh-signups');
    const status = document.getElementById('signup-review-status');
    const date = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short',
    });
    let version = 0;
    let busy = false;

    function setBusy(value) {
        busy = value;
        refresh.disabled = value;
        for (const list of [pendingList, rosterList]) {
            for (const button of list.querySelectorAll('button')) button.disabled = value;
        }
    }

    function render(list, requests, empty) {
        if (!requests.length) {
            const item = document.createElement('li');
            item.textContent = empty;
            list.replaceChildren(item);
            return;
        }
        list.replaceChildren(...requests.map(request => {
            const item = document.createElement('li');
            const name = document.createElement('h4');
            const details = document.createElement('p');
            name.textContent = request.name;
            details.textContent = `${request.email} · Username: ${request.login} · Requested ${date.format(new Date(request.createdAt))} CT`;
            item.append(name, details);
            if (request.status !== 'pending') {
                const decision = document.createElement('p');
                const label = request.status === 'approved' ? 'Approved' : 'Declined';
                decision.textContent = `${label} by ${request.reviewedBy} · ${date.format(new Date(request.reviewedAt))} CT`;
                item.append(decision);
                return item;
            }
            const studentId = document.createElement('p');
            studentId.textContent = `Student ID: ${request.studentId ?? 'Not provided (older request)'}`;
            item.append(studentId);
            const actions = document.createElement('div');
            actions.className = 'admin-actions';
            for (const [decision, label] of [['approve', 'Approve'], ['decline', 'Decline']]) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = label;
                button.setAttribute('aria-label', `${label} signup for ${request.login}`);
                button.addEventListener('click', () => review(request, decision, label));
                actions.append(button);
            }
            item.append(actions);
            return item;
        }));
    }

    function renderRoster(requests) {
        rosterList.replaceChildren();
        if (!requests.length) {
            const empty = document.createElement('li');
            empty.textContent = 'No student IDs retained for school records.';
            rosterList.append(empty);
            return;
        }
        const rows = document.createDocumentFragment();
        for (const request of requests) {
            const item = document.createElement('li');
            const name = document.createElement('h4');
            name.textContent = request.name;
            const details = document.createElement('p');
            details.textContent = `${request.email} · Student ID: ${request.studentId}`;
            const actions = document.createElement('div');
            actions.className = 'admin-actions';
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Clear student ID';
            button.setAttribute('aria-label', `Clear student ID for ${request.name}`);
            button.addEventListener('click', () => {
                if (busy || !window.confirm(`Clear the student ID for ${request.name}? Only do this after the school no longer needs your copy. This won’t change the account.`)) return;
                save(() => api(`/api/admin/signups/${request.id}/student-id`, { method: 'DELETE' }), 'Student ID cleared. The account was not changed.');
            });
            actions.append(button);
            item.append(name, details, actions);
            rows.append(item);
        }
        rosterList.append(rows);
    }

    async function update(view) {
        const { pending, recent, roster = [] } = await api('/api/admin/signups');
        if (view !== version) return;
        render(pendingList, pending, 'No signup requests are waiting for review.');
        render(recentList, recent, 'No recent decisions.');
        renderRoster(roster);
    }

    async function load() {
        if (busy) return;
        const view = version;
        setBusy(true);
        setStatus(status, 'Loading requests…');
        try {
            await update(view);
            if (view === version) setStatus(status, '');
        } catch (error) {
            if (view === version && !onAccessError(error)) {
                const message = error.message === 'https_required'
                    ? 'Open the admin page over HTTPS to view signup requests.'
                    : 'Could not load signup requests. Try refreshing.';
                setStatus(status, message, true);
            }
        } finally {
            if (view === version) setBusy(false);
        }
    }

    async function review(request, decision, label) {
        if (busy) return;
        const approve = decision === 'approve';
        const detail = approve ? 'Only approve after you have verified this applicant separately.' : 'No account will be created.';
        if (!window.confirm(`${label} the signup request for ${request.login}? ${detail}`)) return;
        await save(
            () => api(`/api/admin/signups/${request.id}`, { method: 'PATCH', body: { decision } }),
            approve ? 'Approved. The applicant can now log in.' : 'Declined. No account was created.',
            approve ? onApproved : undefined,
        );
    }

    async function save(action, successMessage, onSaved) {
        const view = version;
        setBusy(true);
        setStatus(status, 'Saving…');
        let saved = false;
        try {
            await action();
            if (view !== version) return;
            saved = true;
            // Don't leave a cleared ID visible if the refresh fails.
            rosterList.replaceChildren();
            pendingList.replaceChildren();
            onSaved?.();
            await update(view);
            if (view === version) setStatus(status, successMessage);
        } catch (error) {
            if (view !== version || onAccessError(error)) return;
            setStatus(status, saved ? 'Change saved. Refresh requests to update the list.' : error.message, true);
        } finally {
            if (view === version) {
                setBusy(false);
                if (saved && !refresh.closest('[hidden]')) refresh.focus();
            }
        }
    }

    refresh.addEventListener('click', load);
    return {
        load,
        clear() {
            version++;
            pendingList.replaceChildren();
            recentList.replaceChildren();
            rosterList.replaceChildren();
            setBusy(false);
            setStatus(status, '');
        },
    };
};
