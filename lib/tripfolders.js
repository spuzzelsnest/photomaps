'use strict';

// Trips from folder names. A folder with "#trip" in its name is a trip, chosen by you:
//
//   Munchen #trip                      the trip "Munchen", with a pin at München (from the name)
//   #trip Munchen                      the same
//   Verlof Engeland #trip=Canterbury   the trip "Verlof Engeland", with a pin at Canterbury
//   Rondreis #trip=48.137,11.575       a pin at these coordinates
//
// Every photo and video in the folder (and the folders inside it) belongs to the trip. Those
// without a location of their own get the trip's place, marked as set by a trip folder
// (item.placedBy = 'trip'); those with GPS keep their own place. Nothing is written into the files.
//
// The folders are found in two places:
//   - the photo and video folders themselves (a folder kept as it is on the disk)
//   - the "trip folder" disks or folders in the settings (TRIP_FOLDERS), such as the NAS a library
//     was copied from with "Sort by year and month": the copies on this computer are recognised by
//     name, size and modified date (within 2 seconds). When such a disk cannot be reached, what was
//     found there the last time is used.
// The place is looked up offline in the GeoNames city list: first the whole name, then its parts
// (Barcelona in "26-09_Barcelona - work trip"), then its words; the largest city of that name wins.

const fsp = require('node:fs/promises');
const path = require('node:path');

const TAG = /#trip(?:\s*=\s*([^#]*))?/i;

// "Munchen #trip" -> { name: 'Munchen', place: 'Munchen' }; null for a folder that is no trip.
function parseTripName(folder) {
	const m = TAG.exec(String(folder || ''));
	if (!m) return null;
	const place = (m[1] || '').trim();
	const name = folder.replace(TAG, ' ').replace(/\s+/g, ' ').replace(/^[\s\-_.,]+|[\s\-_.,]+$/g, '').trim();
	return { name: name || place || 'Trip', place: place || name };
}

// "IMG_101 (2).JPG" -> "img_101.jpg": the copier adds " (2)" when the name was taken.
function baseName(file) {
	const base = path.basename(file);
	const ext = path.extname(base);
	return (base.slice(0, base.length - ext.length).replace(/ \(\d+\)$/, '') + ext).toLowerCase();
}

// The deepest "#trip" folder of a file in a photo or video folder: { key, name, place } or null.
function tripInLibrary(file, root) {
	const rel = path.relative(path.dirname(root), path.dirname(file));
	const parts = rel ? rel.split(path.sep) : [];
	for (let i = parts.length - 1; i >= 0; i--) {
		const trip = parseTripName(parts[i]);
		if (trip) return { key: path.join(path.dirname(root), ...parts.slice(0, i + 1)), ...trip };
	}
	return null;
}

// The media files under the "#trip" folders of a disk: [[name, size, mtime, key]], and the trips by key.
// Only folders inside a trip folder have their files looked at, so a big disk is quick to go through.
async function walkTripFolders(root, { skipDir, mediaType, signal }) {
	await fsp.readdir(root);   // throws when the disk cannot be reached
	const files = [];
	const trips = {};
	const stack = [[root, null]];
	while (stack.length) {
		signal?.throwIfAborted();
		const [dir, trip] = stack.pop();
		const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (skipDir(entry.name)) continue;
				const own = parseTripName(entry.name);
				if (own) trips[full] = own;
				stack.push([full, own ? full : trip]);
			} else if (trip && entry.isFile() && mediaType(entry.name) && !entry.name.startsWith('.')) {
				const st = await fsp.stat(full).catch(() => null);
				if (st && st.size > 0) files.push([baseName(entry.name), st.size, Math.round(st.mtimeMs), trip]);
			}
		}
	}
	return { files, trips };
}

// ---- places by name ----

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// The names to try for a place, best first.
function candidates(place) {
	const out = [norm(place)];
	for (const part of String(place).split(/[-_,()/+&]+/)) out.push(norm(part));
	for (const word of norm(place).split(' ')) if (word.length >= 4 && !/^\d+$/.test(word)) out.push(word);
	return [...new Set(out.filter((c) => c && !/^\d+( \d+)*$/.test(c)))];
}

// { 'normalised name': { name, lat, lng, cc } } for the names asked for, from cities15000.txt.
async function citiesByName(file, wanted) {
	const want = new Set(wanted);
	const best = new Map();
	if (!want.size) return best;
	let text;
	try {
		text = await fsp.readFile(file, 'utf8');
	} catch {
		return best;
	}
	for (const line of text.split('\n')) {
		const f = line.split('\t');
		if (f.length < 15 || f[7] === 'PPLX') continue;
		const population = Number(f[14]) || 0;
		const names = new Set([f[1], f[2], ...f[3].split(',')].map(norm));
		for (const n of names) {
			if (!want.has(n)) continue;
			const old = best.get(n);
			if (!old || population > old.population) best.set(n, { name: f[1], lat: Number(f[4]), lng: Number(f[5]), cc: f[8], population });
		}
	}
	return best;
}

// Trip place specs -> { spec: { lat, lng, place, country, countryCode, by } or null }.
// reverse(lat, lng) names coordinates (lib/importer.js loadPlaces).
async function placeTrips(specs, citiesFile, reverse) {
	const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
	const country = (cc) => { try { return countryNames.of(cc) || cc; } catch { return cc; } };
	const out = {};
	const lookups = [];
	for (const spec of new Set(specs)) {
		const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(spec);
		if (m && Math.abs(Number(m[1])) <= 90 && Math.abs(Number(m[2])) <= 180) {
			const lat = Number(m[1]);
			const lng = Number(m[2]);
			const named = reverse ? reverse(lat, lng) : null;
			out[spec] = { lat, lng, place: named?.place || '', country: named?.country || '', countryCode: named?.countryCode || '', by: 'coordinates' };
		} else {
			lookups.push(spec);
		}
	}
	const cities = await citiesByName(citiesFile, lookups.flatMap(candidates));
	for (const spec of lookups) {
		out[spec] = null;
		for (const c of candidates(spec)) {
			const city = cities.get(c);
			if (!city) continue;
			out[spec] = { lat: city.lat, lng: city.lng, place: city.name, country: country(city.cc), countryCode: city.cc, by: c };
			break;
		}
	}
	return out;
}

// Which trip folder each file of the library belongs to: Map(file -> { key, name, place }).
// found: the library's files (path -> { size, mtime, root }); sources: the trip folder disks.
// cache: what was found on each disk the last time ({ root: { files, trips } }); it is updated.
async function tripFiles(found, sources, cache, { skipDir, mediaType, signal, log }) {
	const out = new Map();
	for (const [file, f] of found) {
		const trip = tripInLibrary(file, f.root);
		if (trip) out.set(file, trip);
	}
	const index = new Map();       // 'name|size' -> [[mtime, key]]
	const trips = {};
	for (const root of sources) {
		let result;
		try {
			result = await walkTripFolders(root, { skipDir, mediaType, signal });
			cache[root] = result;
		} catch (err) {
			if (signal?.aborted) throw err;
			result = cache[root];
			log(result
				? `The trip folders on ${root} could not be read (is it connected?), so the trip folders found there last time are used.`
				: `The trip folders on ${root} could not be read: is it connected?`);
			if (!result) continue;
		}
		Object.assign(trips, result.trips);
		for (const [name, size, mtime, key] of result.files) {
			const k = `${name}|${size}`;
			if (!index.has(k)) index.set(k, []);
			index.get(k).push([mtime, key]);
		}
	}
	if (index.size) {
		for (const [file, f] of found) {
			if (out.has(file)) continue;
			const hits = index.get(`${baseName(file)}|${f.size}`);
			const hit = hits && hits.find(([mtime]) => Math.abs(mtime - f.mtime) <= 2000);
			if (hit) out.set(file, { key: hit[1], ...trips[hit[1]] });
		}
	}
	return out;
}

module.exports = { parseTripName, tripInLibrary, walkTripFolders, tripFiles, placeTrips, candidates };
