document.addEventListener('DOMContentLoaded', async () => {
    const container = document.querySelector('[data-events-list]');
    if (!container) return;

    const formatDate = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago', dateStyle: 'full', timeStyle: 'short',
    });
    const formatDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' });
    const repeats = { daily: 'Daily', weekly: 'Weekly', biweekly: 'Every two weeks' };
    const element = (tag, text, className) => {
        const el = document.createElement(tag);
        el.textContent = text;
        if (className) el.className = className;
        return el;
    };

    try {
        const response = await fetch('/api/events');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { events } = await response.json();
        container.replaceChildren(...events.map(event => {
            const card = element('article', '', 'event-card');
            const date = element('p', '', 'role');
            const start = element('time', formatDate.format(new Date(event.startsAt)));
            const end = element('time', formatDate.format(new Date(event.endsAt)));
            start.dateTime = event.startsAt;
            end.dateTime = event.endsAt;
            const repeatLabel = event.repeatUntil ? repeats[event.frequency] : null;
            if (repeatLabel) date.append(Date.parse(event.startsAt) <= Date.now() ? 'In progress: ' : 'Next: ');
            date.append(start, ' to ', end, ' (Central Time)');
            const location = element('p', '');
            location.append(element('strong', 'Location: '), event.location);
            const add = element('a', repeatLabel ? 'Add series to calendar (.ics)' : 'Add to calendar (.ics)', 'button event-calendar');
            add.href = `/api/events/${encodeURIComponent(event.id)}.ics`;
            add.download = '';
            add.setAttribute('aria-label', repeatLabel
                ? `Add series to calendar (.ics): ${event.title}`
                : `Add to calendar (.ics): ${event.title}`);
            card.append(date, element('h3', event.title), location);
            if (repeatLabel) card.append(element('p', `${repeatLabel} through ${formatDay.format(new Date(event.repeatUntil))}.`));
            if (event.description) card.append(element('p', event.description, 'event-description'));
            card.append(add);
            return card;
        }));
        if (!events.length) container.append(element('p', 'No dated events are scheduled yet.', 'empty-state'));
    } catch (error) {
        container.replaceChildren(element('p', 'Events could not be loaded.', 'empty-state'));
        console.error(error);
    }
});
