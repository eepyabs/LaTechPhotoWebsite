// RFC 5545 §§3.1, 3.3.11: fold UTF-8 octets and escape TEXT property values.
function fold(line) {
    let result = '';
    let width = 0;
    for (const char of line) {
        const size = Buffer.byteLength(char);
        if (width + size > 75) {
            result += '\r\n ';
            width = 1;
        }
        result += char;
        width += size;
    }
    return result;
}

const text = value => value.replace(/([\\;,])/g, '\\$1').replace(/\n/g, '\\n');
const date = iso => iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

module.exports = function eventCalendar(event) {
    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//LA Tech Photography Club//Club Events//EN',
        'BEGIN:VEVENT',
        `UID:${event.id}@latechphoto.club`,
        `DTSTAMP:${date(event.updatedAt)}`,
        `SEQUENCE:${event.revision}`,
        `DTSTART:${date(event.startsAt)}`,
        `DTEND:${date(event.endsAt)}`,
        `SUMMARY:${text(event.title)}`,
        `LOCATION:${text(event.location)}`,
        `DESCRIPTION:${text(event.description)}`,
        'END:VEVENT',
        'END:VCALENDAR',
        '',
    ].map(fold).join('\r\n');
};
