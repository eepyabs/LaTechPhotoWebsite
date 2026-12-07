const { centralTime } = require('./events-store');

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
const localDate = iso => date(`${centralTime(Date.parse(iso))}:00`);
const zone = 'America/Chicago';

function observance(kind, starts, from, to, rule) {
    return [`BEGIN:${kind}`, `DTSTART:${starts}`, `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`,
        `RRULE:FREQ=YEARLY;${rule}`, `END:${kind}`];
}

// US Central rules covering the event editor's supported years (2000 onward).
const centralZone = [
    'BEGIN:VTIMEZONE', `TZID:${zone}`,
    ...observance('DAYLIGHT', '19870405T020000', '-0600', '-0500', 'BYMONTH=4;BYDAY=1SU;UNTIL=20060402T080000Z'),
    ...observance('STANDARD', '19871025T020000', '-0500', '-0600', 'BYMONTH=10;BYDAY=-1SU;UNTIL=20061029T070000Z'),
    ...observance('DAYLIGHT', '20070311T020000', '-0600', '-0500', 'BYMONTH=3;BYDAY=2SU'),
    ...observance('STANDARD', '20071104T020000', '-0500', '-0600', 'BYMONTH=11;BYDAY=1SU'),
    'END:VTIMEZONE',
];

module.exports = function eventCalendar(event) {
    const repeatCount = event.repeatStarts.length;
    const times = repeatCount ? [
        `DTSTART;TZID=${zone}:${localDate(event.startsAt)}`,
        `DTEND;TZID=${zone}:${localDate(event.endsAt)}`,
        `RRULE:FREQ=${event.frequency === 'daily' ? 'DAILY' : 'WEEKLY'};INTERVAL=${event.frequency === 'biweekly' ? 2 : 1};COUNT=${repeatCount + 1}`,
    ] : [`DTSTART:${date(event.startsAt)}`, `DTEND:${date(event.endsAt)}`];
    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//LA Tech Photography Club//Club Events//EN',
        ...(repeatCount ? centralZone : []),
        'BEGIN:VEVENT',
        `UID:${event.id}@latechphoto.club`,
        `DTSTAMP:${date(event.updatedAt)}`,
        `SEQUENCE:${event.revision}`,
        ...times,
        `SUMMARY:${text(event.title)}`,
        `LOCATION:${text(event.location)}`,
        `DESCRIPTION:${text(event.description)}`,
        'END:VEVENT',
        'END:VCALENDAR',
        '',
    ].map(fold).join('\r\n');
};
