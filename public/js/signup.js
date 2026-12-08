document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('signup-form');
    const submit = form.querySelector('button[type="submit"]');
    const status = document.getElementById('signup-status');

    function message(text, error = false) {
        status.textContent = text;
        status.toggleAttribute('data-error', error);
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        message('Submitting…');
        try {
            const response = await fetch(form.action, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
                body: JSON.stringify(Object.fromEntries(new FormData(form))),
            });
            const result = await response.json().catch(() => null);
            if (response.status === 429) {
                const minutes = Math.max(1, Math.ceil((Number(response.headers.get('Retry-After')) || 60) / 60));
                return message(`Too many signup attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`, true);
            }
            if (response.status === 202 && result?.status === 'pending') {
                form.reset();
                form.hidden = true;
                message('If this is a new request, it’s now waiting for a club admin to review it. Contact the club for an update.');
                status.focus();
            } else if (response.status === 400 || response.status === 409) {
                message(result?.error || 'Check your details and try again.', true);
            } else {
                message('Could not submit the request. Try again or contact the club.', true);
            }
        } catch {
            message('Could not submit the request. Check your connection and try again.', true);
        } finally {
            submit.disabled = false;
        }
    });

    form.hidden = false;
});
