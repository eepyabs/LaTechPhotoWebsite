const escape = value => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

module.exports = function renderOfficers(roster) {
    if (!roster.length) return '<p>No officer profiles are listed right now.</p>';
    return roster.map(({ portrait, role, name, bio }) => `<article class="person-card">
        ${portrait ? `<img src="${escape(portrait)}" alt="${escape(name)}" loading="lazy" decoding="async">` : ''}
        <div>
            <p class="role">${escape(role)}</p>
            <h3>${escape(name)}</h3>
            ${bio ? `<p>${escape(bio)}</p>` : ''}
        </div>
    </article>`).join('\n');
};
