const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const clubClock = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const day = 24 * 60 * 60 * 1000;

class EventError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

function centralTime(instant) {
    const parts = Object.fromEntries(clubClock.formatToParts(instant).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function parseLocal(value, field) {
    if (typeof value !== 'string' || !/^[2-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
        throw new EventError(`${field} must be a date and time in Central Time.`);
    }
    // Leave space for the offset probes and UTC export to remain four-digit years.
    if (value.startsWith('9999-')) throw new EventError(`${field} is outside the calendar's supported year range.`);
    const nominal = Date.parse(`${value}:00Z`);
    if (!Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 16) !== value) {
        throw new EventError(`${field} isn't a valid date and time.`);
    }
    // Look on both sides of a possible daylight-saving transition. Round-trip
    // each offset so gaps and repeated wall-clock times never silently shift.
    const offsets = new Set([nominal - day, nominal + day].map(sample => Date.parse(`${centralTime(sample)}:00Z`) - sample));
    const matches = [...offsets].map(offset => nominal - offset).filter(instant => centralTime(instant) === value);
    if (matches.length !== 1) throw new EventError(`${field} is skipped or repeated by a daylight-saving change. Choose another time.`);
    const iso = new Date(matches[0]).toISOString();
    if (iso.startsWith('+')) throw new EventError(`${field} is outside the calendar's supported year range.`);
    return iso;
}

function readText(value, label, max, { optional = false, multiline = false } = {}) {
    if (value === undefined && optional) return '';
    if (typeof value !== 'string' || !value.isWellFormed()) throw new EventError(`${label} must be text.`);
    const text = value.trim().replace(/\r\n?/g, '\n');
    if (!text && !optional) throw new EventError(`${label} is required.`);
    if (text.length > max) throw new EventError(`${label} must be ${max} characters or fewer.`);
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text) || (!multiline && /[\t\n]/.test(text))) {
        throw new EventError(`${label} contains unsupported characters.`);
    }
    return text;
}

const maxRepeatInterval = 31;
const maxRepeatDays = 366;
const addDuration = (start, duration) => new Date(Date.parse(start) + duration).toISOString();

function* repeatDates(first, last, frequency, interval) {
    if (frequency !== 'monthly') {
        const step = (frequency === 'daily' ? 1 : 7) * interval * day;
        for (let date = first + step; date <= last; date += step) yield date;
        return;
    }

    const start = new Date(first);
    const month = new Date(first);
    const dayOfMonth = start.getUTCDate();
    month.setUTCDate(1);
    for (month.setUTCMonth(month.getUTCMonth() + interval); month.getTime() <= last;
        month.setUTCMonth(month.getUTCMonth() + interval)) {
        const candidate = new Date(month.getTime() + (dayOfMonth - 1) * day);
        if (candidate.getUTCMonth() === month.getUTCMonth() && candidate.getTime() <= last) yield candidate.getTime();
    }
}

function validate({ title, startsLocal, endsLocal, location, description, frequency = 'none', repeatUntil, repeatInterval } = {}) {
    const startsAt = parseLocal(startsLocal, 'Start time');
    const endsAt = parseLocal(endsLocal, 'End time');
    const duration = Date.parse(endsAt) - Date.parse(startsAt);
    if (duration <= 0) throw new EventError('End time must be after start time.');
    const titleText = readText(title, 'Title', 120);
    const locationText = readText(location, 'Location', 200);
    const descriptionText = readText(description, 'Description', 2000, { optional: true, multiline: true });
    const repeatStarts = [];
    if (frequency === 'biweekly') {
        frequency = 'weekly';
        repeatInterval = 2;
    }
    if (frequency === 'none') {
        repeatUntil = null;
        repeatInterval = 1;
    } else {
        if (!['daily', 'weekly', 'monthly'].includes(frequency)) throw new EventError('Choose a valid repeat pattern.');
        if (repeatInterval === undefined) repeatInterval = 1;
        if (!Number.isInteger(repeatInterval) || repeatInterval < 1 || repeatInterval > maxRepeatInterval) {
            throw new EventError(`Repeat interval must be a whole number from 1 to ${maxRepeatInterval}.`);
        }
        const first = Date.parse(`${startsLocal.slice(0, 10)}T00:00:00Z`);
        const last = typeof repeatUntil === 'string' && /^[2-9]\d{3}-\d{2}-\d{2}$/.test(repeatUntil)
            ? Date.parse(`${repeatUntil}T00:00:00Z`) : NaN;
        if (!Number.isFinite(last) || new Date(last).toISOString().slice(0, 10) !== repeatUntil) {
            throw new EventError('Choose a valid repeat-through date.');
        }
        if (last - first > maxRepeatDays * day) throw new EventError(`The repeat-through date must be within ${maxRepeatDays} days of the first event.`);
        for (const date of repeatDates(first, last, frequency, repeatInterval)) {
            const local = new Date(date).toISOString().slice(0, 10) + startsLocal.slice(10);
            repeatStarts.push(parseLocal(local, `Repeat on ${local.slice(0, 10)}`));
        }
        if (!repeatStarts.length) throw new EventError('The date range must include at least one repeat.');
    }
    const lastEndsAt = repeatStarts.length ? addDuration(repeatStarts.at(-1), duration) : null;
    if (lastEndsAt?.startsWith('+')) throw new EventError('The final occurrence is outside the supported year range.');
    return [titleText, startsAt, endsAt, locationText, descriptionText, frequency, repeatUntil, repeatInterval,
        JSON.stringify(repeatStarts), lastEndsAt];
}

function migrate(db) {
    db.exec('BEGIN IMMEDIATE');
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS events (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, startsAt TEXT NOT NULL, endsAt TEXT NOT NULL,
            location TEXT NOT NULL, description TEXT NOT NULL, updatedAt TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0, CHECK (endsAt > startsAt)
        ) STRICT; CREATE INDEX IF NOT EXISTS events_by_start ON events(startsAt, id);`);
        // The original release had no schema version. Advance it only after all columns exist.
        const version = db.prepare('PRAGMA user_version').get().user_version;
        if (version === 0) db.exec(`
            ALTER TABLE events ADD COLUMN frequency TEXT NOT NULL DEFAULT 'none'
                CHECK (frequency IN ('none', 'daily', 'weekly', 'biweekly'));
            ALTER TABLE events ADD COLUMN repeatUntil TEXT;
            ALTER TABLE events ADD COLUMN repeatStarts TEXT NOT NULL DEFAULT '[]';
            ALTER TABLE events ADD COLUMN lastEndsAt TEXT;
            PRAGMA user_version=1;`);
        if (version === 0 || version === 1) db.exec(`
            CREATE TABLE events_v2 (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, startsAt TEXT NOT NULL, endsAt TEXT NOT NULL,
                location TEXT NOT NULL, description TEXT NOT NULL, updatedAt TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 0,
                frequency TEXT NOT NULL DEFAULT 'none' CHECK (frequency IN ('none', 'daily', 'weekly', 'monthly')),
                repeatUntil TEXT, repeatStarts TEXT NOT NULL DEFAULT '[]', lastEndsAt TEXT,
                repeatInterval INTEGER NOT NULL DEFAULT 1 CHECK (repeatInterval BETWEEN 1 AND ${maxRepeatInterval}),
                CHECK (endsAt > startsAt)
            ) STRICT;
            INSERT INTO events_v2 (id, title, startsAt, endsAt, location, description, updatedAt, revision,
                frequency, repeatUntil, repeatStarts, lastEndsAt, repeatInterval)
            SELECT id, title, startsAt, endsAt, location, description, updatedAt, revision,
                CASE frequency WHEN 'biweekly' THEN 'weekly' ELSE frequency END, repeatUntil, repeatStarts, lastEndsAt,
                CASE frequency WHEN 'biweekly' THEN 2 ELSE 1 END FROM events;
            DROP TABLE events;
            ALTER TABLE events_v2 RENAME TO events;
            CREATE INDEX events_by_start ON events(startsAt, id);
            PRAGMA user_version=2;`);
        else if (version !== 2) throw new Error(`Unsupported events schema ${version}`);
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

function openEvents({ dataDir }) {
    const db = new DatabaseSync(path.join(dataDir, 'events.sqlite'), { timeout: 5000 });
    try {
        db.exec('PRAGMA journal_mode=WAL');
        migrate(db);
        const fields = 'id, title, startsAt, endsAt, location, description, frequency, repeatUntil, repeatInterval';
        const q = {
            upcoming: db.prepare(`SELECT ${fields}, repeatStarts FROM events WHERE coalesce(lastEndsAt, endsAt) > ?`),
            all: db.prepare(`SELECT ${fields} FROM events ORDER BY startsAt DESC, id`),
            get: db.prepare(`SELECT ${fields}, updatedAt, revision, repeatStarts FROM events WHERE id=?`),
            insert: db.prepare(`INSERT INTO events (${fields}, repeatStarts, lastEndsAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${fields}`),
            update: db.prepare(`UPDATE events SET title=?, startsAt=?, endsAt=?, location=?, description=?, frequency=?, repeatUntil=?,
                repeatInterval=?, repeatStarts=?, lastEndsAt=?, updatedAt=?, revision=revision+1 WHERE id=? RETURNING ${fields}`),
            remove: db.prepare('DELETE FROM events WHERE id=?'),
        };
        return {
            upcoming: (now = new Date().toISOString()) => q.upcoming.all(now).map(({ repeatStarts, ...event }) => {
                if (event.endsAt > now) return event;
                const duration = Date.parse(event.endsAt) - Date.parse(event.startsAt);
                const cutoff = Date.parse(now) - duration;
                const start = JSON.parse(repeatStarts).find(instant => Date.parse(instant) > cutoff);
                return { ...event, startsAt: start, endsAt: addDuration(start, duration) };
            }).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id)),
            all: () => q.all.all().map(event => ({ ...event, startsLocal: centralTime(Date.parse(event.startsAt)), endsLocal: centralTime(Date.parse(event.endsAt)) })),
            get: id => {
                const row = q.get.get(id);
                return row && { ...row, repeatStarts: JSON.parse(row.repeatStarts) };
            },
            create: body => q.insert.get(randomUUID(), ...validate(body), new Date().toISOString()),
            update: (id, body) => q.update.get(...validate(body), new Date().toISOString(), id),
            remove: id => q.remove.run(id).changes !== 0,
            close: () => db.close(),
        };
    } catch (error) {
        db.close();
        throw error;
    }
}

module.exports = { openEvents, EventError, centralTime };
