document.addEventListener('DOMContentLoaded', async () => {
    const container = document.querySelector('[data-events-list]');
    if (!container) return;

    const formatDate = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago', dateStyle: 'full', timeStyle: 'short',
    });
    const formatDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' });
    const centralDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', dateStyle: 'full' });
    const centralClock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', timeStyle: 'short' });
    const units = { daily: 'days', weekly: 'weeks', monthly: 'months' };
    const labels = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', biweekly: 'Every other week' };

    function repeatLabel(event) {
        if (!event.repeatUntil) return null;
        if (event.frequency === 'weekly' && event.repeatInterval === 2) return 'Every other week';
        return event.repeatInterval > 1 && units[event.frequency]
            ? `Every ${event.repeatInterval} ${units[event.frequency]}` : labels[event.frequency];
    }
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
            const card = element('article', '', 'event-card section');
            const schedule = element('p', '');
            const startDate = new Date(event.startsAt);
            const endDate = new Date(event.endsAt);
            const start = element('time', formatDate.format(startDate));
            const sameDay = centralDay.format(startDate) === centralDay.format(endDate);
            const end = element('time', (sameDay ? centralClock : formatDate).format(endDate));
            start.dateTime = event.startsAt;
            end.dateTime = event.endsAt;
            const repeats = repeatLabel(event);
            if (startDate <= new Date()) schedule.append('In progress: ');
            else if (repeats) schedule.append('Next: ');
            schedule.append(start, '–', end, ' Central Time · ', event.location);
            const add = element('a', repeats ? 'Add series to calendar (.ics)' : 'Add to calendar (.ics)', 'button event-calendar');
            add.href = `/api/events/${encodeURIComponent(event.id)}.ics`;
            add.download = '';
            add.setAttribute('aria-label', repeats
                ? `Add series to calendar (.ics): ${event.title}`
                : `Add to calendar (.ics): ${event.title}`);
            card.append(element('h2', event.title), schedule);
            if (event.description) card.append(element('p', event.description, 'event-description'));
            if (repeats) card.append(element('p', `${repeats} through ${formatDay.format(new Date(event.repeatUntil))}.`, 'event-repeat'));
            card.append(add);
            return card;
        }));
        if (!events.length) container.append(element('p', 'No events are scheduled yet.', 'event-list-status'));
    } catch (error) {
        container.replaceChildren(element('p', 'Events could not be loaded.', 'event-list-status'));
        console.error(error);
    }
});
