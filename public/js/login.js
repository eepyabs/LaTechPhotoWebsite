document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('site-login-form');
    const account = document.getElementById('site-account');
    const heading = document.getElementById('account-heading');
    const status = document.getElementById('account-status');
    const logout = document.getElementById('account-logout');
    const submit = form.querySelector('button[type="submit"]');
    const returnToAdmin = new URLSearchParams(location.search).get('next') === 'admin';
    const photoForm = document.getElementById('photo-submission-form');
    const photoSubmit = photoForm.querySelector('button[type="submit"]');
    const photoStatus = document.getElementById('submission-status');
    const tabs = [...account.querySelectorAll('[role="tab"]')];
    let currentUserId = null;
    let accountVersion = 0;

    function selectTab(selected) {
        for (const tab of tabs) {
            const active = tab === selected;
            tab.setAttribute('aria-selected', String(active));
            tab.tabIndex = active ? 0 : -1;
            document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
        }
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
            selectTab(tabs[next]);
            tabs[next].focus();
        });
    }

    function photoMessage(text, error = false) {
        photoStatus.textContent = text;
        photoStatus.toggleAttribute('data-error', error);
    }

    function message(text, error = false) {
        status.textContent = text;
        status.toggleAttribute('data-error', error);
    }

    function show(user) {
        // Only this fixed, same-site destination is allowed; the server still checks the role.
        if (user?.role === 'admin' && returnToAdmin) {
            location.replace('/admin.html');
            return;
        }
        const userId = user?.id ?? null;
        if (currentUserId !== userId) {
            currentUserId = userId;
            accountVersion++;
            photoForm.reset();
            photoSubmit.disabled = false;
            photoMessage('');
        }
        form.hidden = Boolean(user);
        account.hidden = !user;
        heading.textContent = user ? 'Your account' : 'Log in';
        document.getElementById('account-user').textContent = user ? `Signed in as ${user.login}.` : '';
        window.dispatchEvent(new CustomEvent('club-session-change', { detail: user }));
        message('');
    }

    async function checkSession() {
        try {
            const response = await fetch('/api/auth/me', { cache: 'no-store' });
            if (response.status === 401) return show(null);
            if (!response.ok) throw new Error();
            show((await response.json()).user);
        } catch {
            message('Could not check your session. Refresh this page to try again.', true);
        }
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        message('Signing in…');
        try {
            const response = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
                body: JSON.stringify({ login: form.elements.username.value, password: form.elements.password.value }),
            });
            if (response.status === 429) return message('Too many attempts. Wait a few minutes and try again.', true);
            const result = await response.json();
            if (result.error === 'bad_login') return message('Wrong username or password.', true);
            if (result.error === 'disabled') return message('This account is disabled. Contact a club admin.', true);
            if (!response.ok) throw new Error();
            form.reset();
            show(result.user);
            if (!account.hidden) message('You’re signed in.');
        } catch {
            message('Could not sign in. Try again.', true);
        } finally {
            submit.disabled = false;
        }
    });

    photoForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!currentUserId || photoSubmit.disabled) return;
        const file = photoForm.elements.photo.files[0];
        if (file?.size > 32 * 1024 * 1024) {
            photoMessage('Choose a photo no larger than 32 MB.', true);
            return;
        }
        const version = accountVersion;
        photoSubmit.disabled = true;
        photoMessage('Uploading photo. Larger files take a moment to process…');
        try {
            const response = await fetch(photoForm.action, {
                method: 'POST', headers: { 'x-requested-with': 'fetch' }, body: new FormData(photoForm),
            });
            const result = await response.json().catch(() => null);
            if (version !== accountVersion) return;
            if (response.status === 401) {
                show(null);
                message('Your session expired. Sign in and select your photo again.', true);
                form.elements.username.focus();
                return;
            }
            if (response.status !== 201 || !result?.id) {
                photoMessage(result?.error || 'Could not submit the photo. Try again.', true);
                return;
            }
            photoForm.reset();
            photoMessage('Photo submitted for review.');
        } catch {
            if (version === accountVersion) photoMessage('Could not submit the photo. Check your connection and try again.', true);
        } finally {
            if (version === accountVersion) photoSubmit.disabled = false;
        }
    });

    logout.addEventListener('click', async () => {
        logout.disabled = true;
        try {
            const response = await fetch('/api/auth/logout', {
                method: 'POST', headers: { 'x-requested-with': 'fetch' },
            });
            if (!response.ok) throw new Error();
            show(null);
            message('Signed out.');
            form.elements.username.focus();
        } catch {
            message('Could not sign out. Try again.', true);
        } finally {
            logout.disabled = false;
        }
    });

    window.addEventListener('pageshow', event => { if (event.persisted) checkSession(); });
    checkSession();
});
