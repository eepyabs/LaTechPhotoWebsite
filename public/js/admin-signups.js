window.createAdminSignupsView = ({ api, setStatus, onAccessError, onApproved }) => {
    const pendingList = document.getElementById('pending-signups');
    const recentList = document.getElementById('reviewed-signups');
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
        for (const button of pendingList.querySelectorAll('button')) button.disabled = value;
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

    async function update(view) {
        const { pending, recent } = await api('/api/admin/signups');
        if (view !== version) return;
        render(pendingList, pending, 'No signup requests are waiting for review.');
        render(recentList, recent, 'No recent decisions.');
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
            if (view === version && !onAccessError(error)) setStatus(status, 'Could not load signup requests. Try refreshing.', true);
        } finally {
            if (view === version) setBusy(false);
        }
    }

    async function review(request, decision, label) {
        if (busy) return;
        const approve = decision === 'approve';
        const detail = approve ? 'Only approve after you have verified this applicant separately.' : 'No account will be created.';
        if (!window.confirm(`${label} the signup request for ${request.login}? ${detail}`)) return;
        const view = version;
        setBusy(true);
        setStatus(status, 'Saving decision…');
        let saved = false;
        try {
            await api(`/api/admin/signups/${request.id}`, { method: 'PATCH', body: { decision } });
            if (view !== version) return;
            saved = true;
            if (approve) onApproved();
            await update(view);
            if (view === version) setStatus(status, approve ? 'Approved. The applicant can now log in.' : 'Declined. No account was created.');
        } catch (error) {
            if (view !== version || onAccessError(error)) return;
            setStatus(status, saved ? 'Decision saved. Refresh requests to update the list.' : error.message, true);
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
            setBusy(false);
            setStatus(status, '');
        },
    };
};
