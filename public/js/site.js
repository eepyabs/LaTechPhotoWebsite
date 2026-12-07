(function () {
    const storageKey = 'latech-photo-theme';
    const root = document.documentElement;
    try {
        root.dataset.theme = localStorage.getItem(storageKey) === 'dark' ? 'dark' : 'light';
    } catch {
        root.dataset.theme = 'light';
    }

    function updateToggle(toggle) {
        const theme = root.dataset.theme;
        toggle.textContent = theme === 'dark' ? 'Light' : 'Dark';
        toggle.setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`);
    }

    function initAccountNav() {
        const account = document.querySelector('[data-account-link]');
        if (!account) return;
        const admin = document.querySelector('[data-admin-link]');
        let revision = 0;
        function render(user) {
            account.textContent = user ? 'Account' : 'Log in';
            if (admin) admin.hidden = user?.role !== 'admin';
        }
        async function refresh() {
            const request = ++revision;
            try {
                const response = await fetch('/api/auth/me', { cache: 'no-store' });
                const user = response.ok ? (await response.json()).user : null;
                if (request === revision) render(user);
            } catch {
                if (request === revision) render(null);
            }
        }
        window.addEventListener('club-session-change', event => {
            revision++;
            render(event.detail);
        });
        window.addEventListener('pageshow', event => {
            if (event.persisted && !document.getElementById('site-login-form')) refresh();
        });
        // The account page drives the header from its own session check.
        if (!document.getElementById('site-login-form')) refresh();
    }

    document.addEventListener('DOMContentLoaded', () => {
        initAccountNav();
        document.querySelectorAll('[data-current-page]').forEach(pageMarker => {
            const currentPage = pageMarker.dataset.currentPage;
            const activeLink = document.querySelector(`[data-nav="${currentPage}"]`);
            if (activeLink) activeLink.setAttribute('aria-current', 'page');
        });

        document.querySelectorAll('[data-theme-toggle]').forEach(toggle => {
            updateToggle(toggle);
            toggle.addEventListener('click', () => {
                root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
                try { localStorage.setItem(storageKey, root.dataset.theme); } catch { /* Theme remains set for this page. */ }
                updateToggle(toggle);
            });
        });
    });
})();
