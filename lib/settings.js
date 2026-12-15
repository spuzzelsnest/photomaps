'use strict';

// The app's settings live in .env (next to package.json, ignored by git), or in the Windows app in
// settings.env in its data folder (lib/paths.js), so they can be set by hand or on the settings screen. Saving keeps comments and other lines as they are.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENV_FILE } = require('./env');

const KEYS = ['PHOTOS_DIR', 'VIDEOS_DIR', 'VIDEO_COPIES', 'SORT_MEDIA', 'PHOTO_DEST', 'VIDEO_DEST', 'BY_DATE', 'TRIP_FOLDERS', 'HOST', 'PORT'];

function expandHome(dir) {
	if (dir === '~') return os.homedir();
	if (dir.startsWith('~/')) return path.join(os.homedir(), dir.slice(2));
	return dir;
}

// "a, ~/b" -> ['/abs/a', '/Users/me/b']; empty parts dropped, duplicates removed.
function splitDirs(value) {
	const out = [];
	for (const part of String(value || '').split(',')) {
		const dir = part.trim();
		if (!dir) continue;
		const abs = path.resolve(expandHome(dir));
		if (!out.includes(abs)) out.push(abs);
	}
	return out;
}

function current() {
	const port = Number(process.env.PORT) || 8450;
	return {
		photosDirs: splitDirs(process.env.PHOTOS_DIR),
		videosDirs: splitDirs(process.env.VIDEOS_DIR),
		videoCopies: !/^(0|false|no|off)$/i.test(String(process.env.VIDEO_COPIES ?? '1').trim()),
		sortMedia: /^(1|true|yes|on)$/i.test(String(process.env.SORT_MEDIA ?? '0').trim()),
		// "Import a disk": where it copies to, as last chosen ('' until then), and sorted by year and month or not.
		photoDest: splitDirs(process.env.PHOTO_DEST)[0] || '',
		videoDest: splitDirs(process.env.VIDEO_DEST)[0] || '',
		byDate: !/^(0|false|no|off)$/i.test(String(process.env.BY_DATE ?? '1').trim()),
		// Disks or folders with folders marked #trip, such as the NAS a sorted library came from (lib/tripfolders.js).
		tripFolders: splitDirs(process.env.TRIP_FOLDERS),
		host: process.env.HOST || '127.0.0.1',
		port
	};
}

// A value as one .env line, in a form Node's .env reader gives back unchanged.
// Spaces inside are fine as they are; # and quotes need the value quoted.
function envValue(value) {
	const text = String(value);
	if (/[\r\n]/.test(text)) throw new Error('Settings cannot contain line breaks');
	if (!/[#"'`]/.test(text) && text === text.trim()) return text;
	if (!text.includes("'")) return `'${text}'`;
	if (!text.includes('"') && !text.includes('\\')) return `"${text}"`;
	throw new Error(`Cannot store this value in .env: ${text}`);
}

// Writes the given keys into .env (replacing their lines, appending new ones) and into process.env.
function save(values) {
	let lines = [];
	try {
		lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n');
	} catch (err) {
		if (err.code !== 'ENOENT') throw err;
		lines = ['# photomaps settings (also changed by the settings screen). See .env.example.'];
	}
	for (const [key, value] of Object.entries(values)) {
		if (!KEYS.includes(key)) throw new Error(`Unknown setting ${key}`);
		const line = `${key}=${envValue(value)}`;
		const index = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*=`).test(l));
		if (index === -1) {
			if (lines.length && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, line);
			else lines.push(line);
		} else {
			lines[index] = line;
		}
		process.env[key] = String(value);
	}
	if (lines[lines.length - 1] !== '') lines.push('');
	fs.mkdirSync(path.dirname(ENV_FILE), { recursive: true });
	const tmp = `${ENV_FILE}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, lines.join('\n'), { mode: 0o600 });
	fs.renameSync(tmp, ENV_FILE);
}

module.exports = { current, save, expandHome, splitDirs };
