'use strict';

// Loads the photos and videos of your folders into the database and makes the web copies.
//
// One run ("sync") makes the map match the folders in the settings:
//   0. tools    (Windows) download exiftool and ffmpeg the first time, or newer ones when asked
//   0b. copy    ("Import a disk") copy a disk's photos and videos to the photo and video folders,
//               by year and month or as on the disk (lib/copier.js); the disk is only read
//   1. find     walk the folders for photo and video files (size and time only)
//   1b. sort    (SORT_MEDIA=1) move videos found in a photo folder to the same place in the video
//               folder, and photos in a video folder to the photo folder
//   2. read     read date, place and camera with exiftool, only for files that are new or changed
//   2b. hash    a content hash (BLAKE2b, 20 bytes) of every file that has none yet
//   3. pictures make a web-sized copy and a thumbnail of new items (metadata removed)
//   4. videos   make a playable H.264 copy of videos (when VIDEO_COPIES is on)
//   5. places   name places offline (GeoNames) and work out homes and trips
//   6. save     write it all to the database in one go
// Items whose files are all gone (deleted, or their folder taken out of the settings) leave the
// map, and their web copies are deleted. Originals are only ever read, except by the sort step
// (when turned on), which only moves files: it never overwrites or deletes one.
// Dates follow lib/dates.js. When those rules change (DATE_RULES), the dates of the photos on the
// map are read once more (only the dates: no pictures are made again).
// The same photo found twice is shown once: an exact copy (same content hash), or a copy in another
// folder with the same name, time and place. A file that moved or was renamed is recognised by
// its hash, so it keeps its place on the map, its favourite and its caption.

const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { Worker } = require('node:worker_threads');
const zlib = require('node:zlib');
const { ensure: ensureTools, MANAGED } = require('./tools');
const { DATE_TAGS, takenDate } = require('./dates');
const { copyFromDisk } = require('./copier');
const { tripFiles, placeTrips } = require('./tripfolders');
const settingsFile = require('./settings');

const execAsync = promisify(execFile);
// No console window flashing up for every exiftool or ffmpeg call on Windows.
const run = (cmd, args, opts = {}) => execAsync(cmd, args, { windowsHide: true, maxBuffer: 1 << 24, ...opts });

const PHOTO_EXT = new Set(['.jpg', '.jpeg', '.heic', '.heif', '.png', '.tif', '.tiff', '.webp']);
const VIDEO_EXT = new Set(['.mov', '.mp4', '.m4v', '.3gp', '.avi', '.mts', '.mkv', '.mpg', '.mpeg']);
const TAGS = ['-GPSLatitude', '-GPSLongitude', ...DATE_TAGS, '-Make', '-Model'];
// Raised when lib/dates.js reads dates differently: the dates on the map are read once more.
// (2: more date tags, video dates in local time, dates from file names, no "clock never set" dates.
//  3: dates from 1900 on count, not only from 1990.)
const DATE_RULES = 3;
const CITIES_URL = 'https://download.geonames.org/export/dump/cities15000.zip';
const WEB_SIZE = 1280;
// Raised when the web copies ffmpeg makes of photos must be made again (not on a Mac, where sips
// makes them). 2: HEIC photos as one picture, and portrait photos no longer turned twice.
const PICTURE_RULES = 2;
// 1: photos and videos without a location are kept too (lat and lng null), shown under "No location".
// Older runs kept only their path: those files are read once more.
const UNPLACED_RULES = 1;
const hasPlace = (item) => item.lat != null && item.lng != null;
const BATCH = 200;

const PHASES = [
	{ id: 'tools', label: 'Getting the photo tools ready' },
	{ id: 'copy', label: 'Copying from the disk' },
	{ id: 'find', label: 'Looking for photos and videos' },
	{ id: 'sort', label: 'Putting videos and photos in their own folder' },
	{ id: 'read', label: 'Reading dates and places' },
	{ id: 'hash', label: 'Checking file contents' },
	{ id: 'dates', label: 'Reading the dates again' },
	{ id: 'pictures', label: 'Making pictures' },
	{ id: 'videos', label: 'Making videos playable' },
	{ id: 'places', label: 'Naming places and finding trips' },
	{ id: 'save', label: 'Saving' }
];

// Homebrew installs exiftool and ffmpeg here; a server started from an app may not have them on PATH.
for (const dir of ['/opt/homebrew/bin', '/usr/local/bin']) {
	if (!String(process.env.PATH).split(path.delimiter).includes(dir)) process.env.PATH += `${path.delimiter}${dir}`;
}

class UserError extends Error {}

// Folders that are never photo folders: hidden ones, Synology's @eaDir thumbnails, recycle bins
// (also Windows' $RECYCLE.BIN on every drive, where deleted photos wait), Windows' own system folders,
// and the folder where Settings → Duplicates puts extra copies.
const TRASH = '_photomaps-duplicates';
const SYSTEM_DIRS = new Set(['$recycle.bin', 'recycler', 'recycled', 'system volume information', '$windows.~bt', '$windows.~ws', TRASH]);
function skipDir(name) {
	return name.startsWith('.') || name.startsWith('@') || name === '#recycle' || name === '#snapshot' || name === 'node_modules' ||
		SYSTEM_DIRS.has(name.toLowerCase());
}

// Is dir the same as, or inside, other? Also right for a whole drive (D:\ or /).
function within(dir, other) {
	const rel = path.relative(other, dir);
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function mediaType(file) {
	const ext = path.extname(file).toLowerCase();
	return PHOTO_EXT.has(ext) ? 'photo' : VIDEO_EXT.has(ext) ? 'video' : null;
}

// Is the program on PATH? (Windows: also with .exe, .cmd, ... from PATHEXT.)
async function hasCommand(cmd) {
	const exts = process.platform === 'win32' ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
	for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
		for (const ext of exts) {
			try {
				const stat = await fsp.stat(path.join(dir, cmd + ext));
				if (stat.isFile()) return true;
			} catch {
				// not here
			}
		}
	}
	return false;
}

async function detectTools() {
	const [exiftool, ffmpeg, sips] = await Promise.all(['exiftool', 'ffmpeg', 'sips'].map(hasCommand));
	return { exiftool, ffmpeg, sips };
}

function exists(file) {
	return fsp.stat(file).then((s) => s.size > 0, () => false);
}

function itemId(file) {
	return createHash('sha256').update(file).digest('hex').slice(0, 16);
}

// Same photo seen at another path (a copy in another folder): same name, time and place.
function sameShotKey(item) {
	// Without a place, name and time alone are too weak to call two files the same photo.
	if (!hasPlace(item)) return `unplaced|${item.id}`;
	return [String(item.file).toLowerCase(), item.taken, Number(item.lat).toFixed(5), Number(item.lng).toFixed(5)].join('|');
}

// An exiftool record -> the item's fields, or null without a usable location.
function toItem(record, root) {
	const lat = Number(record.GPSLatitude);
	const lng = Number(record.GPSLongitude);
	const type = mediaType(record.SourceFile || '');
	if (!type) return null;
	// No (believable) location: still an item, with lat and lng null, shown under "No location".
	const placed = record.GPSLatitude != null && record.GPSLongitude != null && Number.isFinite(lat) && Number.isFinite(lng) &&
		!(lat === 0 && lng === 0) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
	// lib/dates.js: camera, app, video and GPS dates, then a date in the file name; never a guess.
	const { taken } = takenDate(record, record.SourceFile);
	// Folder names are shown relative to the parent of the chosen folder, so they start with its name.
	const rel = path.relative(path.dirname(root), record.SourceFile);
	return {
		id: itemId(record.SourceFile),
		type,
		lat: placed ? Number(lat.toFixed(6)) : null,
		lng: placed ? Number(lng.toFixed(6)) : null,
		taken,
		year: taken ? Number(taken.slice(0, 4)) : null,
		camera: [...new Set([record.Make, record.Model].filter(Boolean).map((v) => String(v).trim()))].join(' '),
		folder: path.dirname(rel) === '.' ? '' : path.dirname(rel),
		file: path.basename(rel)
	};
}

// The same file, however the path is written: slashes and (on Windows) upper or lower case.
function pathKey(file) {
	const full = path.resolve(file);
	return process.platform === 'win32' ? full.toLowerCase() : full;
}

function exiftool(files, signal, tags = TAGS) {
	return new Promise((resolve, reject) => {
		// File names go in on stdin (-@ -), one per line; they are absolute, so never read as options.
		// QuickTimeUTC: video dates are stored in UTC; exiftool gives them in this computer's local time.
		const child = spawn('exiftool', ['-@', '-', '-j', '-n', '-q', '-q', '-fast', '-charset', 'filename=utf8', '-api', 'QuickTimeUTC=1', ...tags], { signal, windowsHide: true });
		let out = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk) => { out += chunk; });
		child.stderr.resume();
		child.on('error', reject);
		child.on('close', () => {
			try {
				const records = out.trim() ? JSON.parse(out) : [];
				// exiftool answers with its own spelling of each path: on Windows C:/temp/a.jpg for C:\temp\a.jpg.
				// Give every record back the exact path that was asked for, so it can be looked up.
				const asked = new Map(files.map((file) => [pathKey(file), file]));
				for (const record of records) {
					const file = asked.get(pathKey(record.SourceFile || ''));
					if (file) record.SourceFile = file;
				}
				resolve(records);
			} catch (err) {
				reject(new Error(`Could not read exiftool's output: ${err.message}`));
			}
		});
		child.stdin.on('error', () => {});
		child.stdin.end(`${files.join('\n')}\n`);
	});
}

// ---- web copies ----

// Write to a temp name and rename, so an interrupted run never leaves half files behind.
async function makeImage(source, item, out, tools, signal) {
	if (await exists(out)) return;
	const tmp = `${out}.tmp.jpg`;
	const full = `${out}.full.jpg`;
	const scale = `scale='min(${WEB_SIZE},iw)':'min(${WEB_SIZE},ih)':force_original_aspect_ratio=decrease`;
	let upright = false;
	try {
		if (item.type === 'video') {
			const frame = (seek) => run('ffmpeg', ['-v', 'error', '-y', ...seek, '-i', source, '-frames:v', '1', '-vf', scale, '-q:v', '4', tmp], { signal });
			await frame(['-ss', '1']).catch(() => frame([]));
		} else if (tools.sips) {
			await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '75', '-Z', String(WEB_SIZE), source, '--out', tmp], { signal });
		} else {
			// ffmpeg reads a HEIC photo (iPhone) as a grid of tiles and cannot scale it in the same step:
			// make a full-size JPEG of it first. Also when the name does not say HEIC (an iPhone photo
			// saved as .jpg): then the one-step way fails, and the two-step way is tried.
			const twoSteps = async () => {
				await run('ffmpeg', ['-v', 'error', '-y', '-i', source, '-frames:v', '1', '-update', '1', '-q:v', '2', full], { signal });
				await run('ffmpeg', ['-v', 'error', '-y', '-i', full, '-frames:v', '1', '-vf', scale, '-q:v', '4', tmp], { signal });
			};
			if (/\.hei[cf]$/i.test(source)) {
				await twoSteps();
			} else {
				await run('ffmpeg', ['-v', 'error', '-y', '-i', source, '-frames:v', '1', '-vf', scale, '-q:v', '4', tmp], { signal })
					.catch((err) => { if (signal?.aborted) throw err; return twoSteps(); });
			}
			upright = await turnedByFfmpeg(source, tmp, signal);
		}
		// Drop GPS, camera serials and other metadata from the served copy; keep only the orientation,
		// unless ffmpeg already turned the picture upright (then the tag would turn it a second time).
		await run('exiftool', upright
			? ['-q', '-q', '-all=', '-overwrite_original', tmp]
			: ['-q', '-q', '-all=', '-tagsfromfile', '@', '-Orientation', '-overwrite_original', tmp], { signal });
		await fsp.rename(tmp, out);
	} finally {
		await fsp.rm(tmp, { force: true });
		await fsp.rm(full, { force: true });
	}
}

// Did ffmpeg turn the picture upright? Newer ffmpeg (7 and later) follows the photo's orientation
// itself; older versions do not. A photo taken sideways (orientation 5-8) shows which: its width and
// height are swapped in the copy only when ffmpeg turned it.
async function turnedByFfmpeg(source, copy, signal) {
	try {
		const { stdout } = await run('exiftool', ['-j', '-n', '-charset', 'filename=utf8', '-Orientation', '-ImageWidth', '-ImageHeight', source, copy], { signal });
		const [src, out] = JSON.parse(stdout);
		const o = Number(src.Orientation) || 1;
		if (o === 1) return false;
		if (o < 5) return true;   // upside down or mirrored: ffmpeg 7+ turns these too
		const srcWide = src.ImageWidth >= src.ImageHeight;
		const outWide = out.ImageWidth >= out.ImageHeight;
		return srcWide !== outWide;
	} catch (err) {
		if (signal?.aborted) throw err;
		return false;
	}
}

async function makeThumb(src, out, tools, signal) {
	if (await exists(out)) return;
	const tmp = `${out}.tmp.jpg`;
	try {
		if (tools.sips) {
			await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '70', '-Z', '240', src, '--out', tmp], { signal });
		} else {
			await run('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vf', "scale='min(240,iw)':'min(240,ih)':force_original_aspect_ratio=decrease", '-q:v', '5', tmp], { signal });
		}
		await fsp.rename(tmp, out);
	} finally {
		await fsp.rm(tmp, { force: true });
	}
}

async function makeVideo(source, out, signal) {
	if (await exists(out)) return;
	const tmp = `${out}.tmp.mp4`;
	try {
		await run('ffmpeg', ['-v', 'error', '-y', '-i', source, '-map_metadata', '-1',
			'-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26',
			'-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp], { signal });
		await fsp.rename(tmp, out);
	} finally {
		await fsp.rm(tmp, { force: true });
	}
}

// ---- place names (offline, GeoNames cities15000, CC BY 4.0) ----

const RAD = Math.PI / 180;
function distanceKm(aLat, aLng, bLat, bLng) {
	const dLat = (bLat - aLat) * RAD;
	const dLng = (bLng - aLng) * RAD;
	const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLng / 2) ** 2;
	return 12742 * Math.asin(Math.sqrt(h));
}

// Downloads the city list once (about 3 MB) into the data folder. Without it, places stay unnamed.
async function ensureCities(file, signal, log) {
	if (await exists(file)) return true;
	const dir = path.dirname(file);
	const zip = path.join(dir, `cities.${process.pid}.tmp`);
	try {
		log('Downloading the city list for place names (GeoNames, about 3 MB, once)');
		const response = await fetch(CITIES_URL, { signal });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const text = unzipOne(Buffer.from(await response.arrayBuffer()), 'cities15000.txt');
		await fsp.writeFile(zip, text);
		await fsp.rename(zip, file);
		return exists(file);
	} catch (err) {
		if (signal?.aborted) throw err;
		log(`No place names: could not get the city list (${err.message})`);
		return false;
	} finally {
		await fsp.rm(zip, { force: true });
	}
}

// Takes one file out of a zip archive (stored or deflated), without needing unzip on the system.
function unzipOne(buf, name) {
	const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	if (eocd < 0) throw new Error('not a zip file');
	const entries = buf.readUInt16LE(eocd + 10);
	let at = buf.readUInt32LE(eocd + 16);
	for (let i = 0; i < entries; i++) {
		if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('broken zip file');
		const method = buf.readUInt16LE(at + 10);
		const size = buf.readUInt32LE(at + 20);
		const nameLength = buf.readUInt16LE(at + 28);
		const skip = nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
		const local = buf.readUInt32LE(at + 42);
		if (buf.toString('utf8', at + 46, at + 46 + nameLength) === name) {
			const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
			const data = buf.subarray(start, start + size);
			if (method === 0) return data;
			if (method === 8) return zlib.inflateRawSync(data);
			throw new Error(`unsupported zip compression ${method}`);
		}
		at += 46 + skip;
	}
	throw new Error(`${name} not found in the zip file`);
}

async function loadPlaces(file) {
	let text;
	try {
		text = await fsp.readFile(file, 'utf8');
	} catch {
		return null;
	}
	const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
	const grid = new Map();
	for (const line of text.split('\n')) {
		const f = line.split('\t');
		if (f.length < 15 || f[7] === 'PPLX') continue; // skip city districts: name the city itself
		const city = { name: f[1], lat: Number(f[4]), lng: Number(f[5]), cc: f[8] };
		const key = `${Math.floor(city.lat)},${Math.floor(city.lng)}`;
		if (!grid.has(key)) grid.set(key, []);
		grid.get(key).push(city);
	}
	const country = (cc) => {
		try {
			return countryNames.of(cc) || cc;
		} catch {
			return cc;
		}
	};
	return (lat, lng) => {
		let best = null;
		let bestKm = Infinity;
		const la = Math.floor(lat);
		const ln = Math.floor(lng);
		for (let dy = -1; dy <= 1; dy++) {
			for (let dx = -1; dx <= 1; dx++) {
				for (const city of grid.get(`${la + dy},${ln + dx}`) || []) {
					const km = distanceKm(lat, lng, city.lat, city.lng);
					if (km < bestKm) { bestKm = km; best = city; }
				}
			}
		}
		if (!best || bestKm > 60) return null;
		return { place: best.name, countryCode: best.cc, country: country(best.cc) };
	};
}

// ---- trips ----

// Home is worked out per year: the 0.5 degree grid cell (about 50 km) photographed on the
// most different days that year, so neither a move to another city nor one busy holiday
// turns home into a trip.
function homesPerYear(items) {
	const byYear = new Map();
	for (const item of items) {
		// A place set by a trip folder is never home.
		if (!item.year || !item.taken || item.placedBy === 'trip') continue;
		const cell = `${Math.floor(item.lat * 2)},${Math.floor(item.lng * 2)}`;
		if (!byYear.has(item.year)) byYear.set(item.year, new Map());
		const cells = byYear.get(item.year);
		if (!cells.has(cell)) cells.set(cell, []);
		cells.get(cell).push(item);
	}
	const homes = new Map();
	for (const [year, cells] of byYear) {
		const days = (list) => new Set(list.map((i) => i.taken.slice(0, 10))).size;
		const best = [...cells.values()].sort((a, b) => days(b) - days(a) || b.length - a.length)[0];
		const places = new Map();
		for (const item of best) if (item.place) places.set(item.place, (places.get(item.place) || 0) + 1);
		homes.set(year, {
			year,
			name: [...places.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '',
			lat: Number((best.reduce((s, i) => s + i.lat, 0) / best.length).toFixed(4)),
			lng: Number((best.reduce((s, i) => s + i.lng, 0) / best.length).toFixed(4))
		});
	}
	return homes;
}

// Trips: the trip folders you marked with #trip (lib/tripfolders.js), and runs of items more than
// 40 km from that year's home, no gap longer than 3 days, 5 items or more.
// folderTrips: trip folder key -> { name, place: { place, country, ... } or null }.
function findTrips(all, folderTrips = new Map()) {
	const items = all.filter(hasPlace);
	const homes = homesPerYear(items);
	const dated = items.filter((i) => i.taken && !(i.tripFolder && folderTrips.has(i.tripFolder))).sort((a, b) => a.taken.localeCompare(b.taken));
	const runs = [];
	let current = null;
	for (const item of dated) {
		const home = homes.get(item.year);
		const away = home && distanceKm(home.lat, home.lng, item.lat, item.lng) > 40;
		if (!away) { current = null; continue; }
		const time = Date.parse(item.taken.replace(' ', 'T'));
		if (current && time - current.last <= 3 * 86400000) {
			current.items.push(item);
			current.last = time;
		} else {
			current = { items: [item], last: time };
			runs.push(current);
		}
	}
	const trips = runs.filter((r) => r.items.length >= 5).map((r, index) => {
		const places = new Map();
		const countries = new Set();
		for (const item of r.items) {
			if (item.place) places.set(item.place, (places.get(item.place) || 0) + 1);
			if (item.country) countries.add(item.country);
		}
		const top = [...places.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([p]) => p);
		const id = `t${index + 1}`;
		for (const item of r.items) item.trip = id;
		return {
			id,
			name: top.join(', ') || 'Trip',
			countries: [...countries],
			start: r.items[0].taken,
			end: r.items[r.items.length - 1].taken,
			count: r.items.length,
			cover: r.items[Math.floor(r.items.length / 2)].id
		};
	});
	// One trip per trip folder, whatever its photos' places and dates.
	const byFolder = new Map();
	for (const item of all) {
		if (!item.tripFolder || !folderTrips.has(item.tripFolder)) continue;
		if (!byFolder.has(item.tripFolder)) byFolder.set(item.tripFolder, []);
		byFolder.get(item.tripFolder).push(item);
	}
	let n = 0;
	for (const [key, list] of byFolder) {
		const info = folderTrips.get(key);
		const sorted = [...list].sort((a, b) => (a.taken || '9999').localeCompare(b.taken || '9999'));
		const withDate = sorted.filter((i) => i.taken);
		const id = `f${++n}`;
		for (const item of list) item.trip = id;
		const onMap = sorted.filter(hasPlace);
		const pick = onMap.length ? onMap : sorted;
		trips.push({
			id,
			name: info.name,
			countries: [...new Set(list.map((i) => i.country).filter(Boolean))],
			start: withDate[0]?.taken || '',
			end: withDate[withDate.length - 1]?.taken || '',
			count: list.length,
			cover: (withDate.length ? withDate[Math.floor(withDate.length / 2)] : pick[0]).id,
			folder: key,
			place: info.place ? [info.place.place, info.place.country].filter(Boolean).join(', ') : ''
		});
	}
	trips.sort((a, b) => (a.start || '0').localeCompare(b.start || '0'));
	return { trips, homes: [...homes.values()].sort((a, b) => a.year - b.year) };
}

// ---- one import run ----

// Only one import at a time, also between the server and the command line.
function lock(file) {
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const fd = fs.openSync(file, 'wx', 0o600);
			fs.writeSync(fd, String(process.pid));
			fs.closeSync(fd);
			return () => fs.rmSync(file, { force: true });
		} catch (err) {
			if (err.code !== 'EEXIST') throw err;
			const pid = Number(fs.readFileSync(file, 'utf8'));
			let alive = false;
			try {
				alive = pid > 0 && pid !== process.pid && process.kill(pid, 0);
			} catch {
				alive = false;
			}
			if (alive) throw new UserError('Another import is already running.');
			fs.rmSync(file, { force: true });
		}
	}
	throw new UserError('Could not start the import.');
}

async function pool(list, jobs, fn, signal) {
	const queue = [...list];
	const worker = async () => {
		for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
			signal?.throwIfAborted();
			await fn(entry);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, list.length)) }, worker));
}

// Walks one folder; files go into found as path -> { size, mtime, root }.
async function walk(root, found, job, signal) {
	const stack = [root];
	while (stack.length) {
		signal?.throwIfAborted();
		const dir = stack.pop();
		let entries;
		try {
			entries = await fsp.readdir(dir, { withFileTypes: true });
		} catch (err) {
			if (dir === root) throw new UserError(`Cannot open ${root}: ${err.message}`);
			job.log(`Skipped a folder that cannot be read: ${dir}`);
			continue;
		}
		job.detail = path.relative(path.dirname(root), dir) || dir;
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!skipDir(entry.name)) stack.push(full);
			} else if (entry.isFile() && mediaType(entry.name) && !entry.name.startsWith('.')) {
				const stat = await fsp.stat(full).catch(() => null);
				if (stat && stat.size > 0 && !found.has(full)) {
					found.set(full, { size: stat.size, mtime: Math.round(stat.mtimeMs), root });
					job.done = found.size;
				}
			}
		}
	}
}

// Hashes the files on worker threads; each hash goes into hashOf and the hashes table at once.
// stillThere() throws when a chosen folder is gone (a drive that was disconnected during the import).
function hashFiles(files, found, hashOf, store, job, signal, stillThere) {
	if (!files.length) return Promise.resolve();
	const save = store.db.prepare('INSERT OR REPLACE INTO hashes (path, size, mtime, hash) VALUES (?, ?, ?, ?)');
	const count = Math.max(1, Math.min(4, os.cpus().length - 1, files.length));
	return new Promise((resolve, reject) => {
		const queue = files.map((file, id) => ({ id, file }));
		const workers = [];
		let running = 0;
		let finished = false;
		const end = (err) => {
			if (finished) return;
			finished = true;
			signal?.removeEventListener('abort', onAbort);
			for (const w of workers) w.terminate();
			if (err) reject(err);
			else resolve();
		};
		const onAbort = () => end(signal.reason || new Error('Stopped'));
		signal?.addEventListener('abort', onAbort);
		const next = (worker) => {
			const task = queue.shift();
			if (!task) {
				if (--running === 0) end();
				return;
			}
			worker.task = task;
			job.detail = path.relative(path.dirname(found.get(task.file).root), task.file);
			worker.postMessage(task);
		};
		for (let i = 0; i < count; i++) {
			const worker = new Worker(path.join(__dirname, 'hash-worker.js'));
			workers.push(worker);
			running++;
			worker.on('message', (msg) => {
				if (msg.bytes) { job.done += msg.bytes; return; }
				const file = worker.task.file;
				if (msg.hash) {
					const f = found.get(file);
					hashOf.set(file, msg.hash);
					save.run(file, f.size, f.mtime, msg.hash);
				} else {
					// A file that cannot be read: if its drive is gone, stop rather than go on without it.
					stillThere().then(() => {
						job.log(`Could not read ${file} for its hash: ${msg.error}`);
						next(worker);
					}, end);
					return;
				}
				next(worker);
			});
			worker.on('error', end);
			next(worker);
		}
	});
}

// Hash of one file, on a worker thread (the same BLAKE2b as hashFiles).
function hashOne(file) {
	return new Promise((resolve, reject) => {
		const worker = new Worker(path.join(__dirname, 'hash-worker.js'));
		worker.on('message', (msg) => {
			if (msg.bytes) return;
			worker.terminate();
			if (msg.hash) resolve(msg.hash);
			else reject(new Error(msg.error));
		});
		worker.on('error', reject);
		worker.postMessage({ id: 0, file });
	});
}

// Moves a file to a place where no file is yet. Within one drive this is a rename. Across drives
// it is a copy, checked against the original by content hash before the original is removed.
async function moveFile(from, to) {
	await fsp.mkdir(path.dirname(to), { recursive: true });
	if (await fsp.lstat(to).then(() => true, () => false)) throw new Error('a file with that name is already there');
	try {
		await fsp.rename(from, to);
		return;
	} catch (err) {
		if (err.code !== 'EXDEV') throw err;
	}
	await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
	try {
		const stat = await fsp.stat(from);
		await fsp.utimes(to, stat.atimeMs / 1000, stat.mtimeMs / 1000);
		const [a, b] = await Promise.all([hashOne(from), hashOne(to)]);
		if (a !== b) throw new Error('the copy does not match the original');
	} catch (err) {
		await fsp.rm(to, { force: true });
		throw err;
	}
	await fsp.unlink(from);
}

// 1b. sort: a video in a photo folder goes to the same subfolder of the video folder, and a photo in
// a video folder to the photo folder (pix/2026/Munchen/a.mov -> vids/2026/Munchen/a.mov). The first
// photo folder goes with the first video folder, the second with the second, and so on.
// Not moved: a video next to a photo with the same name (an iPhone Live Photo belongs with its
// photo), and a file whose new place is taken. Every move is written to data/moves.tsv.
async function sortMedia(found, roots, store, paths, settings, job, signal) {
	const pairs = [];
	for (let i = 0; i < Math.min(settings.photosDirs.length, settings.videosDirs.length); i++) {
		const photos = settings.photosDirs[i];
		const videos = settings.videosDirs[i];
		if (within(photos, videos) || within(videos, photos)) {
			job.log(`Not sorting ${photos} and ${videos}: one is inside the other.`);
			continue;
		}
		pairs.push({ photos, videos });
	}
	// Files by folder and name without extension, to spot Live Photos (IMG_1.HEIC with IMG_1.MOV).
	const stem = (file) => path.join(path.dirname(file), path.parse(file).name).toLowerCase();
	const names = { photo: new Set(), video: new Set() };
	for (const file of found.keys()) names[mediaType(file)].add(stem(file));
	const moves = [];
	let livePhotos = 0;
	for (const [file, f] of found) {
		const type = mediaType(file);
		for (const { photos, videos } of pairs) {
			const [from, to] = type === 'video' ? [photos, videos] : [videos, photos];
			if (!within(file, from)) continue;
			if (names[type === 'video' ? 'photo' : 'video'].has(stem(file))) {
				livePhotos++;
				break;
			}
			moves.push({ file, target: path.join(to, path.relative(from, file)), f });
			break;
		}
	}
	if (livePhotos) job.log(`${livePhotos} file(s) were left where they are: a photo and a video with the same name belong together (Live Photos).`);
	job.done = 0;
	job.total = moves.length;
	if (!moves.length) return 0;

	const fromRoot = (file) => path.relative(path.dirname(found.get(file).root), file);
	const dropFile = store.db.prepare('DELETE FROM files WHERE path = ?');
	const moveFileRow = store.db.prepare('UPDATE files SET path = ?, mtime = ? WHERE path = ? AND size = ? AND mtime = ?');
	const dropHash = store.db.prepare('DELETE FROM hashes WHERE path = ?');
	const moveHashRow = store.db.prepare('UPDATE hashes SET path = ?, mtime = CASE WHEN mtime IS NULL THEN NULL ELSE ? END WHERE path = ? AND size = ? AND (mtime IS NULL OR mtime = ?)');
	const logFile = path.join(path.dirname(paths.db), 'moves.tsv');
	const failed = new Map();   // folder -> count
	let moved = 0;
	for (const { file, target, f } of moves) {
		signal?.throwIfAborted();
		job.detail = fromRoot(file);
		try {
			await moveFile(file, target);
		} catch (err) {
			const dir = path.dirname(fromRoot(file));
			failed.set(dir, (failed.get(dir) || 0) + 1);
			if (failed.get(dir) === 1) job.log(`Not moved: ${fromRoot(file)} (${err.message})`);
			job.done++;
			continue;
		}
		const stat = await fsp.stat(target).catch(() => null);
		const mtime = stat ? Math.round(stat.mtimeMs) : f.mtime;
		// The database follows the file, so it is not read or hashed again.
		store.transaction(() => {
			dropFile.run(target);
			moveFileRow.run(target, mtime, file, f.size, f.mtime);
			dropHash.run(target);
			moveHashRow.run(target, mtime, file, f.size, f.mtime);
		});
		found.delete(file);
		found.set(target, { size: f.size, mtime, root: roots.find((r) => within(target, r)) });
		fs.appendFileSync(logFile, `${new Date().toISOString()}\t${file}\t${target}\t${f.size}\n`);
		moved++;
		job.done++;
	}
	for (const [dir, n] of failed) if (n > 1) job.log(`${n - 1} more file(s) in ${dir} were not moved.`);
	job.detail = '';
	if (moved) job.log(`Moved ${moved} file(s) to their own folder; the list is in ${logFile}.`);
	return moved;
}

async function sync(store, paths, settings, job, signal, extra = {}) {
	// 0. tools: on Windows, download exiftool and ffmpeg the first time (or newer ones, when asked)
	if (MANAGED) {
		job.phase = 'tools';
		job.done = 0;
		job.total = 0;
		try {
			job.toolsUpdated = await ensureTools(job, signal, { update: !!extra.updateTools });
		} catch (err) {
			if (signal?.aborted) throw err;
			throw new UserError(err.message);
		}
	}
	const tools = await detectTools();
	if (!tools.exiftool) throw new UserError('exiftool is missing. On a Mac: brew install exiftool. On Windows: Settings → Updates → Update the photo tools.');
	if (!tools.sips && !tools.ffmpeg) throw new UserError('ffmpeg is missing. On a Mac: brew install ffmpeg. On Windows: Settings → Updates → Update the photo tools.');
	if (!tools.ffmpeg) job.log('ffmpeg is missing: videos are left out for now.');

	// Folders: no duplicates, and none inside another chosen folder.
	const chosen = [];
	for (const dir of [...settings.photosDirs, ...settings.videosDirs].sort()) {
		if (chosen.some((r) => within(dir, r))) continue;
		chosen.push(dir);
	}
	// A folder that is gone: on a drive that is not connected (its parent is missing too), stop and
	// change nothing, so an unplugged disk or unmounted NAS never empties the map. A folder that was deleted (its
	// parent is still there) is left out, and its photos go off the map.
	const isDirectory = (dir) => fsp.stat(dir).then((st) => st.isDirectory(), () => false);
	const roots = [];
	for (const root of chosen) {
		if (await isDirectory(root)) { roots.push(root); continue; }
		const parent = path.dirname(root);
		if (parent === root || !(await isDirectory(parent))) {
			throw new UserError(`Folder not found: ${root}. Is the drive connected? Nothing was changed.`);
		}
		job.log(`The folder ${root} no longer exists, so its photos and videos are taken off the map.`);
	}
	// Called whenever a file cannot be read. When a chosen folder has gone away since the start
	// (a NAS or drive that was disconnected), every file on it would fail and its photos would drop
	// off the map; so the import stops instead, before anything is saved. The hashes and file
	// information found so far are kept, so the next import goes on from there.
	const stillThere = async () => {
		for (const root of roots) {
			if (!(await isDirectory(root))) {
				throw new UserError(`The folder ${root} cannot be reached any more. Is the drive still connected? The import stopped and the map was not changed; the next import goes on from where this one stopped.`);
			}
		}
	};
	await fsp.mkdir(paths.media, { recursive: true });

	// 0. copy: "Import a disk" copies the disk to the photo and video folders first
	if (extra.copy) {
		const saveHash = store.db.prepare('INSERT OR REPLACE INTO hashes (path, size, mtime, hash) VALUES (?, ?, ?, ?)');
		job.copied = await copyFromDisk(extra.copy, {
			walk, exiftool, mediaType, UserError,
			saveHash: (file, size, mtime, hash) => saveHash.run(file, size, mtime, hash)
		}, job, signal);
	}

	// 1. find
	job.phase = 'find';
	job.done = 0;
	job.total = 0;
	const found = new Map();
	for (const root of roots) await walk(root, found, job, signal);
	job.detail = '';

	// 1b. sort
	job.phase = 'sort';
	const moved = settings.sortMedia ? await sortMedia(found, roots, store, paths, settings, job, signal) : 0;

	const known = new Map();
	for (const row of store.db.prepare('SELECT path, size, mtime, item_id, hash FROM files').all()) known.set(row.path, row);
	const existing = new Map(store.items().map((item) => [item.id, item]));
	if (roots.length && found.size === 0 && existing.size > 0) {
		throw new UserError('No photos or videos found in the chosen folders, so nothing was changed. Is the drive connected?');
	}

	// 2. read: only files that are new or changed since the last run
	const unplacedRules = Number(store.meta('unplacedRules') || 0);
	const toRead = [...found].filter(([file, f]) => {
		const k = known.get(file);
		// A file without a location from before UNPLACED_RULES: read again, so it gets an item.
		return !k || k.size !== f.size || k.mtime !== f.mtime || (unplacedRules < UNPLACED_RULES && k.item_id == null);
	}).map(([file]) => file);
	const changed = new Set(toRead.filter((file) => known.has(file)));
	job.phase = 'read';
	job.done = 0;
	job.total = toRead.length;
	const rows = new Map();          // path -> item id or null, for files read now
	const candidates = [];           // [path, item] with a location
	let unreadTotal = 0;             // files exiftool gave no answer for
	const saveNoPlace = store.db.prepare('INSERT OR REPLACE INTO files (path, size, mtime, item_id) VALUES (?, ?, ?, NULL)');
	// Several exiftool runs at once: each spends much of its time waiting for the disk.
	// Each batch keeps its own list, so the order of the candidates does not depend on which run ends first.
	const batches = [];
	for (let i = 0; i < toRead.length; i += BATCH) batches.push({ files: toRead.slice(i, i + BATCH), candidates: [] });
	await pool(batches, Math.max(1, Math.min(4, os.cpus().length)), async ({ files: batch, candidates: batchCandidates }) => {
		const where = path.relative(path.dirname(found.get(batch[0]).root), path.dirname(batch[0]));
		job.detail = where;
		const records = await exiftool(batch, signal);
		const answered = new Set();
		const withPlace = new Set();
		for (const record of records) {
			if (!found.has(record.SourceFile)) continue;
			answered.add(record.SourceFile);
			const item = toItem(record, found.get(record.SourceFile).root);
			if (item) {
				batchCandidates.push([record.SourceFile, item]);
				withPlace.add(record.SourceFile);
			}
		}
		const unread = batch.length - answered.size;
		unreadTotal += unread;
		if (unread) await stillThere();
		if (unread) job.log(`${unread} file(s) in ${where} could not be read; they keep what they had and are tried again next time`);
		// Files without a location are remembered right away, so a stopped run does not read them again.
		// A file exiftool gave no answer for is left as it was (and read again next time).
		store.transaction(() => {
			for (const file of batch) {
				if (withPlace.has(file) || !answered.has(file)) continue;
				rows.set(file, null);
				const f = found.get(file);
				saveNoPlace.run(file, f.size, f.mtime);
			}
		});
		job.done += batch.length;
	}, signal);
	for (const b of batches) candidates.push(...b.candidates);

	// The new places are known now: the map can show them as dots while the rest is made.
	job.preview = candidates.filter(([, item]) => hasPlace(item)).map(([, item]) => ({ lat: item.lat, lng: item.lng, type: item.type, taken: item.taken }));

	// 2b. hash: every file without a hash for its current size and time. Hashes from an earlier
	// run, a stopped run or an imported list (same path and size) are used as they are.
	const cachedHash = store.db.prepare('SELECT size, mtime, hash FROM hashes WHERE path = ?');
	const hashOf = new Map();      // path -> hash
	const toHash = [];
	let hashBytes = 0;
	for (const [file, f] of found) {
		const k = known.get(file);
		if (k && k.hash && k.size === f.size && k.mtime === f.mtime) { hashOf.set(file, k.hash); continue; }
		const c = cachedHash.get(file);
		if (c && c.size === f.size && (c.mtime === null || c.mtime === f.mtime)) { hashOf.set(file, c.hash); continue; }
		toHash.push(file);
		hashBytes += f.size;
	}
	job.phase = 'hash';
	job.unit = 'bytes';
	job.done = 0;
	job.total = hashBytes;
	await hashFiles(toHash, found, hashOf, store, job, signal, stillThere);
	delete job.unit;
	job.detail = '';

	// Link files to items, in this order:
	//   the same file (same path) keeps its item;
	//   the same content (hash) as a file of an item, also one that is gone now (moved or renamed);
	//   the same name, time and place as an item (a copy that was re-saved).
	const byHash = new Map();      // hash -> item id
	for (const [file, k] of known) {
		const hash = found.has(file) ? hashOf.get(file) : k.hash;
		if (hash && k.item_id && !changed.has(file) && existing.has(k.item_id) && !byHash.has(hash)) byHash.set(hash, k.item_id);
	}
	const shots = new Map([...existing.values()].map((item) => [sameShotKey(item), item.id]));
	const fresh = new Map();       // new items by id
	const redo = new Set();        // existing items whose file changed: make the web copies again
	let recognised = 0;            // files found again by their content at another path
	for (const [file, item] of candidates) {
		const hash = hashOf.get(file);
		let id = existing.has(item.id) || fresh.has(item.id) ? item.id : null;
		if (!id && hash && byHash.has(hash)) {
			id = byHash.get(hash);
			if (existing.has(id)) recognised++;
		}
		if (!id) id = shots.get(sameShotKey(item));
		if (id && existing.has(id) && changed.has(file) && id === item.id) {
			delete existing.get(id).placedBy;
			Object.assign(existing.get(id), item);
			redo.add(id);
		}
		if (!id) {
			id = item.id;
			fresh.set(id, item);
			shots.set(sameShotKey(item), id);
		}
		if (hash && !byHash.has(hash)) byHash.set(hash, id);
		rows.set(file, id);
	}

	// Every file still there, with the item it belongs to.
	const linked = new Map();      // path -> item id
	for (const [file] of found) {
		const id = rows.has(file) ? rows.get(file) : known.get(file)?.item_id;
		if (id) linked.set(file, id);
	}
	const sourceOf = new Map();    // item id -> one original to make the web copies from
	for (const [file, id] of linked) if (!sourceOf.has(id)) sourceOf.set(id, file);

	// 2c. dates: when the date rules changed, read the dates of the photos already on the map again
	// (only the dates, from the same original the pictures are made from).
	const dateRules = Number(store.meta('dateRules') || 1);
	if (dateRules < DATE_RULES) {
		const recheck = [...existing.keys()].filter((id) => sourceOf.has(id) && !redo.has(id)).map((id) => [sourceOf.get(id), id]);
		job.phase = 'dates';
		job.done = 0;
		job.total = recheck.length;
		if (recheck.length) job.log(`Dates are read in a better way now: reading the dates of ${recheck.length} photos and videos on the map again.`);
		let redated = 0;
		for (let i = 0; i < recheck.length; i += BATCH) {
			signal?.throwIfAborted();
			const batch = recheck.slice(i, i + BATCH);
			const records = await exiftool(batch.map(([file]) => file), signal, DATE_TAGS);
			const byFile = new Map(records.map((r) => [r.SourceFile, r]));
			for (const [file, id] of batch) {
				const record = byFile.get(file);
				if (!record) continue;
				const item = existing.get(id);
				const { taken } = takenDate(record, file);
				if (taken === (item.taken || '')) continue;
				item.taken = taken;
				item.year = taken ? Number(taken.slice(0, 4)) : null;
				redated++;
			}
			job.done = Math.min(recheck.length, i + batch.length);
		}
		if (redated) job.log(`${redated} photos and videos got a better date.`);
	}

	// 3. pictures: new items, changed ones, and any whose web copy went missing
	const media = (id, ext) => path.join(paths.media, `${id}${ext}`);
	// Pictures made by ffmpeg under older rules could be a HEIC tile or turned twice (sideways): make them once more.
	if (!tools.sips && Number(store.meta('pictureRules') || 1) < PICTURE_RULES) {
		for (const [id, item] of existing) if (item.type === 'photo' && sourceOf.has(id)) redo.add(id);
	}
	for (const id of redo) {
		for (const ext of ['.jpg', '.t.jpg', '.mp4']) await fsp.rm(media(id, ext), { force: true });
	}
	const all = new Map([...existing].filter(([id]) => sourceOf.has(id)));
	for (const [id, item] of fresh) all.set(id, item);
	const needPictures = [];
	for (const [id, item] of all) {
		if (fresh.has(id) || redo.has(id) || !(await exists(media(id, '.jpg'))) || !(await exists(media(id, '.t.jpg')))) {
			needPictures.push(item);
		}
	}
	job.phase = 'pictures';
	job.done = 0;
	job.total = needPictures.length;
	const failed = new Set();
	await pool(needPictures, Math.min(4, os.cpus().length), async (item) => {
		const source = sourceOf.get(item.id);
		job.detail = item.folder ? `${item.folder}/${item.file}` : item.file;
		try {
			if (item.type === 'video' && !tools.ffmpeg) throw new Error('needs ffmpeg');
			await makeImage(source, item, media(item.id, '.jpg'), tools, signal);
			await makeThumb(media(item.id, '.jpg'), media(item.id, '.t.jpg'), tools, signal);
			job.recent.push(`/media/photos/${item.id}.t.jpg`);
			if (job.recent.length > 24) job.recent.shift();
		} catch (err) {
			if (signal?.aborted) throw err;
			await stillThere();
			failed.add(item.id);
			job.log(`Skipped ${source}: ${String(err.stderr || err.message).trim().split('\n')[0]}`);
		}
		job.done++;
	}, signal);

	// 4. videos
	job.phase = 'videos';
	job.done = 0;
	const needVideos = [];
	if (settings.videoCopies && tools.ffmpeg) {
		for (const [id, item] of all) {
			if (item.type === 'video' && !failed.has(id) && !(await exists(media(id, '.mp4')))) needVideos.push(item);
		}
	}
	job.total = needVideos.length;
	await pool(needVideos, 2, async (item) => {
		job.detail = item.folder ? `${item.folder}/${item.file}` : item.file;
		try {
			await makeVideo(sourceOf.get(item.id), media(item.id, '.mp4'), signal);
		} catch (err) {
			if (signal?.aborted) throw err;
			await stillThere();
			job.log(`No playable copy of ${sourceOf.get(item.id)}: ${String(err.stderr || err.message).trim().split('\n')[0]}`);
		}
		job.done++;
	}, signal);

	// 5. places, homes and trips, over everything on the map
	job.phase = 'places';
	job.done = 0;
	job.total = 0;
	job.detail = '';
	for (const id of failed) all.delete(id);

	// 5a. trip folders (lib/tripfolders.js): the places they set last time are taken off, then set again.
	for (const item of all.values()) {
		if (item.placedBy === 'trip') Object.assign(item, { lat: null, lng: null });
		delete item.placedBy;
		delete item.tripFolder;
	}
	const folderTrips = new Map();
	{
		const sources = [...(settings.tripFolders || [])];
		// The disk copied from now: when it has trip folders, it is remembered as a trip folder disk.
		const copySources = (extra.copy?.sources || []).filter((s) => !sources.some((t) => within(s, t)));
		const cache = store.meta('tripFolderCache', {}) || {};
		const fileTrip = await tripFiles(found, [...sources, ...copySources], cache, { skipDir, mediaType, signal, log: job.log });
		const added = copySources.filter((s) => cache[s] && Object.keys(cache[s].trips).length);
		if (added.length) {
			settingsFile.save({ TRIP_FOLDERS: [...sources, ...added].join(',') });
			job.log(`${added.join(', ')} has folders marked #trip; it is now in Settings → Trips from folder names.`);
		}
		const keep = {};
		for (const s of [...sources, ...added]) if (cache[s]) keep[s] = cache[s];
		store.setMeta('tripFolderCache', keep);
		const tripOfItem = new Map();
		for (const [file, trip] of fileTrip) {
			const id = linked.get(file);
			if (id && all.has(id) && !tripOfItem.has(id)) tripOfItem.set(id, trip);
		}
		if (tripOfItem.size) {
			const specs = [...new Set([...tripOfItem.values()].map((t) => t.place).filter(Boolean))];
			let placed = {};
			if (specs.length && await ensureCities(paths.cities, signal, job.log)) {
				placed = await placeTrips(specs, paths.cities, await loadPlaces(paths.cities));
			}
			for (const [id, trip] of tripOfItem) {
				const item = all.get(id);
				const where = placed[trip.place] || null;
				item.tripFolder = trip.key;
				if (!folderTrips.has(trip.key)) folderTrips.set(trip.key, { name: trip.name, place: where, spec: trip.place, count: 0, set: 0 });
				const info = folderTrips.get(trip.key);
				info.count++;
				if (!hasPlace(item) && where) {
					Object.assign(item, { lat: where.lat, lng: where.lng, place: where.place, country: where.country, countryCode: where.countryCode, placedBy: 'trip' });
					info.set++;
				}
			}
			const lines = [...folderTrips.values()].sort((a, b) => a.name.localeCompare(b.name)).map((t) => (t.place
				? `${t.name}: ${t.count} at ${[t.place.place, t.place.country].filter(Boolean).join(', ')}${t.set ? ` (${t.set} without GPS placed there)` : ''}`
				: `${t.name}: ${t.count}, but "${t.spec}" is not in the city list, so no pin (name the place: #trip=City)`));
			job.log(`Trips from folders marked #trip: ${lines.join('; ')}.`);
		}
	}

	for (const item of all.values()) if (!hasPlace(item)) Object.assign(item, { place: '', country: '', countryCode: '' });
	const needPlace = [...all.values()].filter((item) => hasPlace(item) && item.placedBy !== 'trip' && (!('place' in item) || fresh.has(item.id) || redo.has(item.id)));
	if (needPlace.length && await ensureCities(paths.cities, signal, job.log)) {
		const lookup = await loadPlaces(paths.cities);
		for (const item of needPlace) {
			const place = lookup(item.lat, item.lng);
			if (place) Object.assign(item, place);
			else Object.assign(item, { place: '', country: '', countryCode: '' });
		}
	}
	const items = [...all.values()];
	for (const item of items) {
		// Folder and file name as they are now, also for a photo that moved to another folder.
		const source = sourceOf.get(item.id);
		const rel = path.relative(path.dirname(found.get(source).root), source);
		item.folder = path.dirname(rel) === '.' ? '' : path.dirname(rel);
		item.file = path.basename(rel);
		delete item.trip;
		item.image = `/media/photos/${item.id}.jpg`;
		item.thumb = `/media/photos/${item.id}.t.jpg`;
		if (item.type === 'video' && await exists(media(item.id, '.mp4'))) item.video = `/media/photos/${item.id}.mp4`;
		else delete item.video;
	}
	items.sort((a, b) => (a.taken || '9999').localeCompare(b.taken || '9999') || String(a.folder).localeCompare(String(b.folder)) || String(a.file).localeCompare(String(b.file)));
	const { trips, homes } = findTrips(items, folderTrips);

	// 6. save, all at once
	signal?.throwIfAborted();
	await stillThere();
	job.phase = 'save';
	const removed = [...existing.keys()].filter((id) => !all.has(id));
	const putFile = store.db.prepare('INSERT OR REPLACE INTO files (path, size, mtime, item_id, hash) VALUES (?, ?, ?, ?, ?)');
	const setHash = store.db.prepare('UPDATE files SET hash = ? WHERE path = ?');
	const dropFile = store.db.prepare('DELETE FROM files WHERE path = ?');
	const dropHash = store.db.prepare('DELETE FROM hashes WHERE path = ?');
	const putItem = store.db.prepare('INSERT OR REPLACE INTO items (id, data) VALUES (?, ?)');
	const dropItem = store.db.prepare('DELETE FROM items WHERE id = ?');
	store.transaction(() => {
		for (const file of known.keys()) {
			if (!found.has(file)) {
				dropFile.run(file);
				dropHash.run(file);
			}
		}
		for (const [file, id] of rows) {
			// A file whose web copy failed is not remembered, so the next run tries it again.
			if (id && failed.has(id)) dropFile.run(file);
			else if (id) putFile.run(file, found.get(file).size, found.get(file).mtime, id, hashOf.get(file) ?? null);
		}
		for (const [file, hash] of hashOf) setHash.run(hash, file);
		for (const id of removed) dropItem.run(id);
		for (const item of items) putItem.run(item.id, JSON.stringify(item));
		store.setMeta('trips', trips);
		store.setMeta('homes', homes);
		store.setMeta('generated', new Date().toISOString());
		store.setMeta('dateRules', DATE_RULES);
		store.setMeta('pictureRules', PICTURE_RULES);
		store.setMeta('unplacedRules', UNPLACED_RULES);
	});
	for (const id of removed) {
		for (const ext of ['.jpg', '.t.jpg', '.mp4']) await fsp.rm(media(id, ext), { force: true });
	}

	// What the last import saw, so an empty map can say why it is empty.
	const onMap = items.filter(hasPlace).length;
	const noPlace = items.length - onMap;
	const lastImport = { at: new Date().toISOString(), files: found.size, unread: unreadTotal, noPlace, total: onMap };
	store.setMeta('lastImport', lastImport);

	return {
		lastImport,
		added: [...fresh.keys()].filter((id) => all.has(id) && hasPlace(all.get(id))).length,
		addedUnplaced: [...fresh.keys()].filter((id) => all.has(id) && !hasPlace(all.get(id))).length,
		removed: removed.length,
		total: onMap,
		unplaced: noPlace,
		trips: trips.length,
		skipped: failed.size,
		files: found.size,
		recognised,
		moved,
		toolsUpdated: job.toolsUpdated || [],
		copied: job.copied || null,
		duplicates: store.duplicates().reduce((n, group) => n + group.files.length - 1, 0)
	};
}

// The import job the server runs; status() is what the loading screen shows.
function createImporter(store, paths) {
	let job = null;
	let controller = null;

	function status() {
		if (!job) return { state: 'idle', phases: PHASES };
		const { log, preview, ...out } = job;
		return { ...out, phases: job.phases || PHASES, elapsed: Math.round(((job.finished || Date.now()) - job.started) / 1000) };
	}

	function start(settings, extra = {}) {
		if (job?.state === 'running') throw new UserError('An import is already running.');
		const unlock = lock(paths.lock);
		controller = new AbortController();
		const messages = [];
		// The steps the loading screen lists: only the ones this run can do.
		const phases = PHASES.filter((p) => (p.id !== 'copy' || extra.copy) && (p.id !== 'tools' || MANAGED) && (p.id !== 'sort' || settings.sortMedia) &&
			(p.id !== 'dates' || Number(store.meta('dateRules') || 1) < DATE_RULES) && (p.id !== 'videos' || settings.videoCopies));
		job = {
			phases,
			state: 'running',
			phase: phases[0].id,
			done: 0,
			total: 0,
			detail: '',
			recent: [],
			messages,
			started: Date.now(),
			log(message) {
				console.log(`import: ${message}`);
				messages.push(message);
				if (messages.length > 50) messages.shift();
			}
		};
		const current = job;
		sync(store, paths, settings, current, controller.signal, extra)
			.then((summary) => {
				Object.assign(current, { state: 'done', summary, detail: '' });
				console.log(`import: done, ${summary.added} added, ${summary.removed} removed, ${summary.total} on the map`);
			})
			.catch((err) => {
				const stopped = controller.signal.aborted;
				Object.assign(current, {
					state: stopped ? 'stopped' : 'error',
					error: stopped ? 'Stopped. The map is as it was before.' : err instanceof UserError ? err.message : `Something went wrong: ${err.message}`
				});
				if (!stopped && !(err instanceof UserError)) console.error(err);
			})
			.finally(() => {
				current.finished = Date.now();
				unlock();
			});
		return status();
	}

	function stop() {
		if (job?.state === 'running') controller.abort();
		return status();
	}

	// The places found so far in the running import (dots on the map before the pictures are made).
	function preview() {
		return job?.state === 'running' && job.preview ? job.preview : [];
	}

	// After starting over: the last import's summary no longer says anything about the map.
	function forget() {
		if (job?.state !== 'running') job = null;
	}

	return { status, start, stop, preview, forget };
}

module.exports = { createImporter, detectTools, UserError, mediaType, skipDir, within, walk, exiftool, hashOne, lock, PHASES, TRASH };
