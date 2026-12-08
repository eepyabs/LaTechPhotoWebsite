(function () {
    window.createAdminOfficersView = function ({ api, setStatus, onAccessError }) {
        const base = '/api/admin/officers';
        const list = document.getElementById('officer-list');
        const status = document.getElementById('officer-status');
        const form = document.getElementById('officer-form');
        const formStatus = document.getElementById('officer-form-status');
        const add = document.getElementById('officer-add');
        const cancel = document.getElementById('officer-cancel');
        const currentPortrait = document.getElementById('officer-current-portrait');
        const removeOption = document.getElementById('officer-remove-option');
        let editingId = null;
        let roster = [];
        let busy = false;
        let loaded = false;
        let view = 0;

        function element(tag, text, className) {
            const node = document.createElement(tag);
            if (text) node.textContent = text;
            if (className) node.className = className;
            return node;
        }

        function closeForm() {
            editingId = null;
            form.reset();
            form.hidden = true;
            currentPortrait.replaceChildren();
            setStatus(formStatus, '');
        }

        function openForm(officer) {
            form.reset();
            editingId = officer?.id ?? null;
            document.getElementById('officer-form-heading').textContent = officer ? 'Edit officer' : 'Add officer';
            for (const key of ['name', 'role', 'bio']) form.elements.namedItem(key).value = officer?.[key] ?? '';
            currentPortrait.hidden = removeOption.hidden = !officer?.portrait;
            currentPortrait.replaceChildren();
            if (officer?.portrait) {
                const photo = element('img', '', 'officer-current-portrait');
                photo.src = officer.portrait;
                photo.alt = 'Current portrait';
                currentPortrait.append(photo);
            }
            document.getElementById('officer-portrait-label').textContent = officer?.portrait ? 'Replace portrait (optional)' : 'Portrait (optional)';
            setStatus(formStatus, '');
            form.hidden = false;
            form.elements.namedItem('name').focus();
        }

        function showRoster() {
            list.replaceChildren(...roster.map((officer, index) => {
                const row = element('li', '', 'officer-row');
                const summary = element('div', '', 'officer-summary');
                const meta = element('div');
                const portrait = element(officer.portrait ? 'img' : 'span', '', 'officer-thumb');
                if (officer.portrait) {
                    portrait.src = officer.portrait;
                    portrait.alt = '';
                } else portrait.setAttribute('aria-hidden', 'true');
                meta.append(element('h3', officer.name), element('p', officer.role, 'officer-help'));
                summary.append(portrait, meta);
                const actions = element('div', '', 'admin-actions officer-actions');
                const url = `${base}/${encodeURIComponent(officer.id)}`;
                function action(label, handler, disabled = false) {
                    const button = element('button', label);
                    button.type = 'button';
                    button.disabled = disabled;
                    button.dataset.officerAction = label;
                    button.setAttribute('aria-label', `${label}: ${officer.name}`);
                    button.addEventListener('click', () => { if (!busy) handler(); });
                    actions.append(button);
                }
                action('Edit', () => openForm(officer));
                for (const [direction, atEdge] of [['up', index === 0], ['down', index === roster.length - 1]]) {
                    action(`Move ${direction}`, () => change(url + '/move', { method: 'POST', body: { direction } }, 'Display order updated.', {
                        focusId: officer.id, focusAction: `Move ${direction}`,
                    }), atEdge);
                }
                action('Remove', () => {
                    if (window.confirm(`Remove “${officer.name}” from the public roster?`)) {
                        change(url, { method: 'DELETE' }, 'Officer removed.', { deletedId: officer.id });
                    }
                });
                row.dataset.officerId = officer.id;
                row.append(summary, actions);
                return row;
            }));
            if (!roster.length) list.append(element('li', 'No officers are listed yet.', 'officer-help'));
        }

        function setBusy(value) {
            busy = value;
            add.disabled = value || !loaded;
            for (const control of form.elements) control.disabled = value;
            if (value) list.setAttribute('aria-busy', 'true');
            else list.removeAttribute('aria-busy');
        }

        function focusRow(id, action) {
            const row = [...list.children].find(item => item.dataset.officerId === id);
            const buttons = [...(row?.querySelectorAll('button:not(:disabled)') ?? [])];
            (buttons.find(button => button.dataset.officerAction === action) ?? buttons[0] ?? add).focus();
        }

        async function refresh() {
            const request = view;
            const result = await api(base);
            if (request !== view) return;
            roster = result.officers;
            showRoster();
            loaded = true;
        }

        async function load() {
            if (busy) return;
            const request = view;
            setBusy(true);
            setStatus(status, 'Loading officers…');
            try {
                await refresh();
                if (request === view) setStatus(status, '');
            } catch (error) {
                if (request === view && !onAccessError(error)) setStatus(status, 'Could not load the roster. Reopen this tab to try again.', true);
            } finally {
                if (request === view) setBusy(false);
            }
        }

        async function change(url, options, success, { fromForm, deletedId, focusId, focusAction } = {}) {
            if (busy) return;
            const request = view;
            const feedback = fromForm ? formStatus : status;
            setStatus(feedback, 'Saving…');
            setBusy(true);
            try {
                const result = await api(url, options);
                if (request !== view) return;
                if (fromForm || (deletedId && deletedId === editingId)) closeForm();
                setStatus(status, success);
                try { await refresh(); }
                catch (error) {
                    if (request === view && !onAccessError(error)) {
                        loaded = false;
                        list.replaceChildren();
                        setStatus(status, `${success} Reopen this tab to reload the roster.`, true);
                    }
                }
                if (request === view && !list.closest('[hidden]')) {
                    setBusy(false);
                    focusRow(focusId ?? result?.id, focusAction);
                }
            } catch (error) {
                if (request === view && !onAccessError(error)) setStatus(feedback, error.message, true);
            } finally {
                if (request === view) setBusy(false);
            }
        }

        add.addEventListener('click', () => openForm());
        cancel.addEventListener('click', () => {
            const id = editingId;
            closeForm();
            focusRow(id, 'Edit');
        });
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (busy) return;
            const body = new FormData(form);
            const id = editingId;
            change(id ? `${base}/${encodeURIComponent(id)}` : base, { method: id ? 'PUT' : 'POST', body },
                id ? 'Officer profile updated.' : 'Officer added.', { fromForm: true, focusId: id });
        });
        return {
            load,
            clear() {
                view++;
                loaded = false;
                roster = [];
                setBusy(false);
                closeForm();
                list.replaceChildren();
                setStatus(status, '');
            },
        };
    };
})();
