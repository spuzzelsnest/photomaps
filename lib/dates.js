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
// Checks: a real calendar date and time; not before 1900 (scanned prints and old videos count) or
// more than a day in the future;
// not one of the "clock never set" dates cameras and file systems fall back to
// (1970-01-01, 1980-01-01, 1904-01-01, 2000-01-01 00:00, 2001-01-01 00:00, 0000:00:00).

const DATE_TAGS = ['-DateTimeOriginal', '-DateCreated', '-CreateDate', '-MediaCreateDate', '-TrackCreateDate', '-GPSDateTime'];
const ORDER = ['DateTimeOriginal', 'DateCreated', 'CreateDate', 'MediaCreateDate', 'TrackCreateDate', 'GPSDateTime'];
const MIN_YEAR = 1900;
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

// ---------------------------------------------------------------- sorting into year and month folders
// For "Sort by year and month" the folders a file comes from count too, so a disk that is already
// sorted by hand (Kerst 1987, 1995-07 zee, juli 1992 Spanje) is not scattered over other years:
//   1. a date inside the file, unless it looks like a scan date: no camera make or model in the
//      file and later than the year in its folder name (a 1987 print scanned in 2026)
//   2. a date in the file name
//   3. a year (and month) in the name of the deepest folder that has one
//   4. most (80%) of the other photos in the same folder have a date in one month, or one year
//      (done by the copier, which sees the whole folder)
//   5. the file's modified date, marked as a guess
// A year without a month gives 'YYYY-00', which becomes the folder YYYY/YYYY-00.

const MONTHS = {
	jan: 1, januari: 1, january: 1, janvier: 1, feb: 2, februari: 2, february: 2, fevrier: 2, février: 2,
	mrt: 3, maart: 3, mar: 3, march: 3, mars: 3, apr: 4, april: 4, avril: 4, mei: 5, may: 5, mai: 5,
	jun: 6, juni: 6, june: 6, juin: 6, jul: 7, juli: 7, july: 7, juillet: 7, aug: 8, augustus: 8, august: 8, aout: 8, août: 8,
	sep: 9, sept: 9, september: 9, septembre: 9, okt: 10, oct: 10, oktober: 10, october: 10, octobre: 10,
	nov: 11, november: 11, novembre: 11, dec: 12, december: 12, decembre: 12, décembre: 12
};

// { year, month (0 when the folder gives none), folder } from the deepest folder name with a year, or null.
// folders: the folder names from the top down ('pix', '1996', 'Schoolreis 6e leerjaar').
function folderDate(folders, now = Date.now()) {
	const thisYear = new Date(now).getFullYear();
	for (let i = folders.length - 1; i >= 0; i--) {
		const name = String(folders[i] || '');
		const m = /(?<!\d)(19\d\d|20\d\d)(?!\d)/.exec(name);
		if (!m) continue;
		const year = Number(m[1]);
		if (year < MIN_YEAR || year > thisYear) continue;
		let month = 0;
		const mm = new RegExp(`(?<!\\d)${year}[-_ .](\\d{1,2})(?!\\d)`).exec(name);
		if (mm && Number(mm[1]) >= 1 && Number(mm[1]) <= 12) month = Number(mm[1]);
		else {
			for (const word of name.toLowerCase().split(/[^a-zà-ÿ]+/)) {
				if (word && MONTHS[word]) { month = MONTHS[word]; break; }
			}
		}
		return { year, month, folder: name };
	}
	return null;
}

const hasCamera = (record) => Boolean(String(record?.Make ?? '').trim() || String(record?.Model ?? '').trim());

// Like takenDate, for sorting: { taken: 'YYYY-MM-DD HH:MM:SS' or 'YYYY-MM' or '', source }.
// record needs Make and Model as well as the date tags.
function sortDate(record, file, folders = [], mtime = null, now = Date.now()) {
	const fd = folderDate(folders, now);
	let inside = null;
	for (const tag of ORDER) {
		const text = parseTag(record && record[tag], now);
		if (text) { inside = { taken: text, source: tag }; break; }
	}
	const scan = inside && fd && !hasCamera(record) && Number(inside.taken.slice(0, 4)) > fd.year;
	if (inside && !scan) return inside;
	const named = fromName(file || (record && record.SourceFile), now);
	if (named) return { taken: named, source: 'file name' };
	if (fd) return { taken: `${fd.year}-${pad(fd.month)}`, source: scan ? 'folder name, scan' : 'folder name' };
	return takenDate({}, '', mtime, now);
}

// The month (or year) most of a folder's dates share: 'YYYY-MM', 'YYYY-00', or '' when there is none.
// dates: the believable dates of the files in one folder (at least 3 are needed).
function folderConsensus(dates) {
	if (dates.length < 3) return '';
	const top = (key) => {
		const counts = new Map();
		for (const d of dates) counts.set(key(d), (counts.get(key(d)) || 0) + 1);
		let best = ['', 0];
		for (const e of counts) if (e[1] > best[1]) best = e;
		return best[1] / dates.length >= 0.8 ? best[0] : '';
	};
	const month = top((d) => d.slice(0, 7));
	if (month) return month;
	const year = top((d) => d.slice(0, 4));
	return year ? `${year}-00` : '';
}

module.exports = { DATE_TAGS, takenDate, parseTag, fromName, folderDate, sortDate, folderConsensus };
