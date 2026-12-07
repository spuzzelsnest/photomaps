'use strict';

// When was a photo or video taken? Used for "Sort by year and month" and for the date on the map.
//
// Tried in this order; the first date that passes the checks wins:
//   1. DateTimeOriginal   the moment the shutter was pressed (EXIF), in the camera's local time
//   2. DateCreated        XMP / IPTC: kept by Photos, Lightroom and many apps that rewrite a file
//   3. CreateDate         EXIF "digitized"; for videos the QuickTime date, read with
//                         -api QuickTimeUTC so exiftool gives it in local time, not UTC
//   4. MediaCreateDate, TrackCreateDate   other video dates (also local time)
//   5. GPSDateTime        the satellite time (UTC), when nothing else is there
//   6. the file name      IMG_20260326_110621.jpg, PXL_20260326_..., VID-20260326-WA0001.mp4,
//                         Screenshot 2026-03-26 at 11.06.21.png, Schermafbeelding 2026-03-26 ...
//   7. the file's own date (modified), only where asked for (folder sorting), and marked as a guess
//
// Checks: a real calendar date and time; not before 1990 or more than a day in the future;
// not one of the "clock never set" dates cameras and file systems fall back to
// (1970-01-01, 1980-01-01, 1904-01-01, 2000-01-01 00:00, 2001-01-01 00:00, 0000:00:00).

const DATE_TAGS = ['-DateTimeOriginal', '-DateCreated', '-CreateDate', '-MediaCreateDate', '-TrackCreateDate', '-GPSDateTime'];
const ORDER = ['DateTimeOriginal', 'DateCreated', 'CreateDate', 'MediaCreateDate', 'TrackCreateDate', 'GPSDateTime'];
const MIN_YEAR = 1990;
const UNSET = new Set(['2000-01-01 00:00:00', '2001-01-01 00:00:00']);

const pad = (n) => String(n).padStart(2, '0');

// 'YYYY-MM-DD HH:MM:SS' when the parts make a believable date, else ''.
function build(y, mo, d, h = 0, mi = 0, s = 0, now = Date.now()) {
	[y, mo, d, h, mi, s] = [y, mo, d, h, mi, s].map(Number);
	if (![y, mo, d, h, mi, s].every(Number.isInteger)) return '';
	if (y < MIN_YEAR || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 60) return '';
	const check = new Date(Date.UTC(y, mo - 1, d));
	if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return '';   // 31 February
	if (Date.UTC(y, mo - 1, d) > now + 86400000) return '';                         // in the future
	const text = `${y}-${pad(mo)}-${pad(d)} ${pad(h)}:${pad(mi)}:${pad(s)}`;
	return UNSET.has(text) ? '' : text;
}

// An exiftool date ("2026:03:26 11:06:21", "+02:00", ".123" or "Z" after it, or a date only).
function parseTag(raw, now) {
	const m = /^(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(raw ?? '').trim());
	return m ? build(m[1], m[2], m[3], m[4] || 0, m[5] || 0, m[6] || 0, now) : '';
}

const NAME_PATTERNS = [
	// 20260326_110621, 20260326-110621, IMG_20260326_110621, PXL_20260326_110621123
	/(?:^|[^\d])(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/,
	// 2026-03-26 at 11.06.21, 2026-03-26 11-06-21, 2026-03-26_11.06.21
	/(?:^|[^\d])(\d{4})-(\d{2})-(\d{2})(?:\s+at\s+|[\s_T]+)(\d{2})[.:-](\d{2})[.:-](\d{2})/,
	// IMG-20260326-WA0001 (WhatsApp), date only
	/(?:^|[^\d])(\d{4})(\d{2})(\d{2})-WA\d+/i,
	// 2026-03-26 anywhere, date only
	/(?:^|[^\d])(\d{4})-(\d{2})-(\d{2})(?:[^\d]|$)/
];

function fromName(file, now) {
	const name = String(file || '').split(/[\\/]/).pop();
	for (const re of NAME_PATTERNS) {
		const m = re.exec(name);
		if (!m) continue;
		const text = build(m[1], m[2], m[3], m[4] || 0, m[5] || 0, m[6] || 0, now);
		if (text) return text;
	}
	return '';
}

// { taken: 'YYYY-MM-DD HH:MM:SS' or '', source: which rule gave it }
// mtime (ms) is only used when given: for sorting into folders, not for the date shown on the map.
function takenDate(record, file, mtime = null, now = Date.now()) {
	for (const tag of ORDER) {
		const text = parseTag(record && record[tag], now);
		if (text) return { taken: text, source: tag };
	}
	const named = fromName(file || (record && record.SourceFile), now);
	if (named) return { taken: named, source: 'file name' };
	if (mtime != null) {
		const d = new Date(mtime);
		if (Number.isFinite(d.getTime())) {
			const text = build(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), now);
			if (text) return { taken: text, source: 'file date' };
		}
	}
	return { taken: '', source: 'none' };
}

module.exports = { DATE_TAGS, takenDate, parseTag, fromName };
