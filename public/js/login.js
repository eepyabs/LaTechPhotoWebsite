document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('site-login-form');
    const account = document.getElementById('site-account');
    const heading = document.getElementById('account-heading');
    const status = document.getElementById('account-status');
    const logout = document.getElementById('account-logout');
    const submit = form.querySelector('button[type="submit"]');
    const returnToAdmin = new URLSearchParams(location.search).get('next') === 'admin';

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
