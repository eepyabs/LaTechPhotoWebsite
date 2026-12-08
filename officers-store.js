const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const seed = [
    ['Cason Smith', 'President and Founder', 'Cason founded the club to create a place where photographers could share knowledge and build a stronger creative community at Tech.', 'cason'],
    ['Sky Dycus', 'Public Relations Management', 'Sky supports outreach, networking, and event ideas, with local knowledge of Ruston and experience in photography and graphic design.', 'sky'],
    ['Abbie Wallen', 'Information Technology Management', "Abbie supports the club's technology, including tools that help members connect, join, and share work more easily.", 'abbie'],
];

class OfficerError extends Error {
    constructor(message, status) { super(message); this.status = status; }
}

function openOfficers({ dataDir }) {
    const db = new DatabaseSync(path.join(dataDir, 'officers.sqlite'), { timeout: 5000 });
    function transaction(operation) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const result = operation();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }
    try {
        db.exec('PRAGMA journal_mode=WAL');
        transaction(() => {
            if (db.prepare('PRAGMA user_version').get().user_version === 1) return;
            db.exec(`CREATE TABLE officers (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, bio TEXT NOT NULL,
                position INTEGER NOT NULL, seedPortrait TEXT, portraitId TEXT UNIQUE, portraitBytes BLOB
            ) STRICT;`);
            const insert = db.prepare('INSERT INTO officers(id, name, role, bio, position, seedPortrait) VALUES (?, ?, ?, ?, ?, ?)');
            seed.forEach(([name, role, bio, portrait], i) => insert.run(randomUUID(), name, role, bio, i, portrait));
            db.exec('PRAGMA user_version=1');
        });
        const fields = 'id, name, role, bio, seedPortrait, portraitId';
        const ordered = db.prepare(`SELECT ${fields} FROM officers ORDER BY position, id`);
        const get = db.prepare(`SELECT ${fields}, position FROM officers WHERE id=?`);
        const add = db.prepare(`INSERT INTO officers(id, name, role, bio, position, portraitId, portraitBytes)
            VALUES (?, ?, ?, ?, (SELECT coalesce(max(position)+1, 0) FROM officers), ?, ?)`);
        const updateText = db.prepare('UPDATE officers SET name=?, role=?, bio=? WHERE id=?');
        const updatePhoto = db.prepare('UPDATE officers SET seedPortrait=NULL, portraitId=?, portraitBytes=? WHERE id=?');
        const remove = db.prepare('DELETE FROM officers WHERE id=?');
        const position = db.prepare('UPDATE officers SET position=? WHERE id=?');
        const photo = db.prepare('SELECT portraitBytes FROM officers WHERE portraitId=?');
        const present = ({ id, name, role, bio, seedPortrait, portraitId }) => ({
            id, name, role, bio,
            portrait: portraitId ? `/officer-portraits/${portraitId}.webp` : seedPortrait ? `/assets/team/${seedPortrait}.png` : null,
        });
        function requireOfficer(id) {
            const officer = get.get(id);
            if (!officer) throw new OfficerError('That officer profile no longer exists.', 404);
            return officer;
        }
        return {
            list: () => ordered.all().map(present),
            portrait: id => photo.get(id)?.portraitBytes,
            create: ({ name, role, bio, portrait }) => transaction(() => {
                if (ordered.all().length >= 30) throw new OfficerError('The roster already has 30 officers.', 409);
                const id = randomUUID();
                add.run(id, name, role, bio, portrait ? randomUUID() : null, portrait ?? null);
                return present(requireOfficer(id));
            }),
            update: (id, { name, role, bio, portrait, removePortrait }) => transaction(() => {
                requireOfficer(id);
                updateText.run(name, role, bio, id);
                if (portrait || removePortrait) updatePhoto.run(portrait ? randomUUID() : null, portrait ?? null, id);
                return present(requireOfficer(id));
            }),
            move: (id, direction) => transaction(() => {
                const current = requireOfficer(id);
                const roster = ordered.all();
                const neighbor = roster[roster.findIndex(officer => officer.id === id) + (direction === 'up' ? -1 : 1)];
                if (!neighbor) return;
                const other = requireOfficer(neighbor.id);
                position.run(other.position, id);
                position.run(current.position, other.id);
            }),
            remove: id => {
                if (!remove.run(id).changes) throw new OfficerError('That officer profile no longer exists.', 404);
            },
            close: () => db.close(),
        };
    } catch (error) {
        db.close();
        throw error;
    }
}

module.exports = { openOfficers, OfficerError };
