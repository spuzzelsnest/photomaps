'use strict';

// photomaps' JSON API.
//
//   GET  /api/photos            the map: { generated, homes, trips, items }
//   GET  /api/notes             favourites and captions: { "<id>": { fav, caption } }
//   PUT  /api/notes/<id>        body { fav, caption } -> the saved note
//   GET  /api/import            progress of the running (or last) import
//   POST /api/import            start an import with the current settings        (this computer only)
//   POST /api/import/stop       stop it                                           (this computer only)
//   GET  /api/settings          folders and options                               (this computer only)
//   PUT  /api/settings          save them to .env, and start an import            (this computer only)
//   GET  /api/folders?path=     sub-folders, to pick a folder                     (this computer only)
//   GET  /api/duplicates        files with the same content as another file       (this computer only)
//   POST /api/duplicates/scan   check the photo and video folders for duplicates   (this computer only)
//   POST /api/duplicates/move   { id } move the extra copies of that check aside   (this computer only)
//   POST /api/start-over        { confirm: 'start over' } empty the database and the web copies (this computer only)
//   POST /api/copy              "Import a disk": copy a disk to the photo and video folders, then load
//   GET  /api/version           the running photomaps version
//   GET  /api/count?path=       how many photos and videos are in a folder and the folders inside
//   GET  /api/import/preview    places found so far by the running import: [{ lat, lng, type, taken }]
//   GET  /api/updates           newer photomaps, exiftool or ffmpeg?                    (this computer only)
//   POST /api/tools/update      download newer exiftool and ffmpeg (Windows), then look for new photos
//
// Anything that changes data only takes JSON from the page itself (same origin). Settings,
// imports and folder browsing also need the request to come from this computer, by a
// localhost address, so nobody else on the network can point the app at other folders.
// There is no login: keep HOST=127.0.0.1 unless you trust your network.

const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SECURITY_HEADERS } = require('./static-server');
const settings = require('./settings');
const { UserError, mediaType, skipDir, detectTools, within, lock } = require('./importer');
const paths = require('./paths');
const tools = require('./tools');
const { appUpdate, currentVersion } = require('./updates');
const { createDedupe } = require('./dedupe');

const ID = /^[0-9a-f]{16}$/;
const MAX_BODY = 16 * 1024;
const MAX_CAPTION = 500;
const MAX_FOLDERS = 20;

function sendJson(res, status, value) {
	const body = JSON.stringify(value);
	res.writeHead(status, {
		...SECURITY_HEADERS,
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(body),
		'Cache-Control': 'no-store'
	});
	res.end(body);
}

function sameOrigin(req) {
	const origin = req.headers.origin;
	if (!origin) return req.headers['sec-fetch-site'] === 'same-origin';
	try {
		return new URL(origin).host === req.headers.host;
	} catch {
		return false;
	}
}

// From a browser on this computer: a loopback address, and a localhost name in the Host header
// (the name check stops other websites from reaching the API through DNS tricks).
function fromThisComputer(req) {
	const ip = req.socket.remoteAddress || '';
	const loopback = ip === '127.0.0.1' || ip === '::1' || ip.startsWith('::ffff:127.');
	const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1').toLowerCase();
	return loopback && ['localhost', '127.0.0.1', '::1'].includes(host);
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on('data', (chunk) => {
			size += chunk.length;
			if (size <= MAX_BODY) chunks.push(chunk);
		});
		req.on('end', () => {
			if (size > MAX_BODY) reject(Object.assign(new Error('Too large'), { status: 413 }));
			else resolve(Buffer.concat(chunks).toString('utf8'));
		});
		req.on('error', reject);
	});
}

async function readJson(req) {
	if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
		throw Object.assign(new Error('Send JSON'), { status: 415 });
	}
	let input;
	try {
		input = JSON.parse(await readBody(req));
	} catch (err) {
		throw Object.assign(new Error(err.status ? 'Too large' : 'Bad JSON'), { status: err.status || 400 });
	}
	if (!input || typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('Bad request'), { status: 400 });
	return input;
}

function cleanCaption(value) {
	// Plain text only: drop control characters except newlines and tabs, trim, cap the length.
	return String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, MAX_CAPTION);
}

async function isDir(dir) {
	return fsp.stat(dir).then((s) => s.isDirectory(), () => false);
}

// The folder list from the page: absolute paths (or ~/...) of folders that exist.
async function cleanFolders(value, label) {
	if (!Array.isArray(value)) throw new UserError(`${label}: send a list of folders`);
	if (value.length > MAX_FOLDERS) throw new UserError(`${label}: at most ${MAX_FOLDERS} folders`);
	const out = [];
	for (const raw of value) {
		const text = String(raw ?? '').trim();
		if (!text) continue;
		if (text.includes(',')) throw new UserError(`Folder names with a comma cannot be used: ${text}`);
		const dir = settings.expandHome(text);
		if (!path.isAbsolute(dir)) throw new UserError(`Give the full path of the folder: ${text}`);
		const abs = path.resolve(dir);
		if (!(await isDir(abs))) throw new UserError(`Folder not found: ${abs}`);
		if (!out.includes(abs)) out.push(abs);
	}
	return out;
}

// Places to start picking a folder: home, Pictures, Videos, and the drives of this computer
// (/Volumes on a Mac, /media and /mnt on Linux, drive letters on Windows).
async function shortcuts() {
	const home = os.homedir();
	const list = [
		{ name: 'Home', path: home },
		{ name: 'Pictures', path: path.join(home, 'Pictures') },
		{ name: process.platform === 'darwin' ? 'Movies' : 'Videos', path: path.join(home, process.platform === 'darwin' ? 'Movies' : 'Videos') },
		{ name: 'Desktop', path: path.join(home, 'Desktop') }
	];
	const drivesIn = async (dir) => (await fsp.readdir(dir).catch(() => []))
		.filter((name) => !name.startsWith('.'))
		.map((name) => ({ name, path: path.join(dir, name), drive: true }));
	if (process.platform === 'win32') {
		for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') list.push({ name: `${letter}:`, path: `${letter}:\\`, drive: true });
	} else if (process.platform === 'darwin') {
		list.push(...await drivesIn('/Volumes'));
	} else {
		list.push(...await drivesIn(path.join('/media', os.userInfo().username)), ...await drivesIn('/mnt'), ...await drivesIn('/run/media'));
	}
	const out = [];
	for (const entry of list) if (await isDir(entry.path)) out.push(entry);
	return out;
}

// One folder for the picker. Paths are made here, so the page works the same on every system.
async function listFolder(dir) {
	const entries = await fsp.readdir(dir, { withFileTypes: true });
	const folders = [];
	let photos = 0;
	let videos = 0;
	for (const entry of entries) {
		if (entry.isDirectory() && !skipDir(entry.name)) folders.push(entry.name);
		else if (entry.isFile() && !entry.name.startsWith('.')) {
			const type = mediaType(entry.name);
			if (type === 'photo') photos++;
			if (type === 'video') videos++;
		}
	}
	folders.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
	// Breadcrumbs: every folder from the top (/ or C:\) down to this one.
	const crumbs = [];
	for (let at = dir; ; at = path.dirname(at)) {
		crumbs.unshift({ name: path.basename(at) || at, path: at });
		if (path.dirname(at) === at) break;
	}
	const parent = path.dirname(dir);
	return {
		path: dir,
		parent: parent === dir ? null : parent,
		crumbs,
		folders: folders.map((name) => ({ name, path: path.join(dir, name) })),
		photos,
		videos
	};
}

// Where "Import a disk" suggests to copy to: a photomaps folder in Pictures and in Videos (Movies on a Mac).
// The app passes Windows' own Pictures and Videos folders (they can be moved, e.g. to OneDrive).
function defaultDest(kind) {
	const known = kind === 'photos' ? process.env.PHOTOMAPS_PICTURES : process.env.PHOTOMAPS_VIDEOS;
	const folder = kind === 'photos' ? 'Pictures' : process.platform === 'darwin' ? 'Movies' : 'Videos';
	return path.join(known || path.join(os.homedir(), folder), 'photomaps');
}

// Photos and videos in a folder and the folders inside, counted for the import screen.
// Stops counting after a while on a very big or slow disk.
async function countMedia(root) {
	const out = { photos: 0, videos: 0, bytes: 0, partial: false };
	const stack = [root];
	const until = Date.now() + 15000;
	while (stack.length) {
		if (Date.now() > until) { out.partial = true; break; }
		const dir = stack.pop();
		const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			if (entry.isDirectory()) { if (!skipDir(entry.name)) stack.push(path.join(dir, entry.name)); continue; }
			if (!entry.isFile() || entry.name.startsWith('.')) continue;
			const type = mediaType(entry.name);
			if (!type) continue;
			out[type === 'photo' ? 'photos' : 'videos']++;
			out.bytes += await fsp.stat(path.join(dir, entry.name)).then((s) => s.size, () => 0);
		}
	}
	return out;
}

function createApi({ store, importer }) {
	const dedupe = createDedupe({ walk: require('./importer').walk });
	const notWhileImporting = () => {
		if (importer.status().state === 'running') throw new UserError('Wait until the photos are loaded, then check again.');
	};
	let cache = { generated: undefined, body: null };

	// The whole map as one JSON text, made again only when an import changed it.
	function photosBody() {
		const generated = store.meta('generated');
		if (cache.generated !== generated || !cache.body) {
			cache = {
				generated,
				body: JSON.stringify({ generated, homes: store.meta('homes', []), trips: store.meta('trips', []), items: store.items() })
			};
		}
		return cache.body;
	}

	async function settingsOut() {
		const now = settings.current();
		return {
			...now,
			photoDest: now.photoDest || defaultDest('photos'),
			videoDest: now.videoDest || defaultDest('videos'),
			version: currentVersion(),
			tools: { ...(await detectTools()), managed: tools.MANAGED },
			items: store.itemCount(),
			duplicates: store.duplicates().map((group) => group.files.length - 1).reduce((a, b) => a + b, 0),
			generated: store.meta('generated'),
			lastImport: store.meta('lastImport') || null
		};
	}

	const routes = {
		'GET /api/photos': (req, res) => {
			const body = photosBody();
			res.writeHead(200, {
				...SECURITY_HEADERS,
				'Content-Type': 'application/json; charset=utf-8',
				'Content-Length': Buffer.byteLength(body),
				'Cache-Control': 'no-cache'
			});
			res.end(req.method === 'HEAD' ? undefined : body);
		},

		'GET /api/notes': (req, res) => sendJson(res, 200, store.notes()),

		'GET /api/import': (req, res) => {
			const status = importer.status();
			if (fromThisComputer(req)) return sendJson(res, 200, status);
			// Others see that the map is loading, without folder names.
			const { state, phase, phases, done, total, unit, elapsed, summary } = status;
			sendJson(res, 200, { state, phase, phases, done, total, unit, elapsed, summary });
		},

		'POST /api/import': { local: true, handler: async (req, res) => {
			await readJson(req);
			sendJson(res, 202, importer.start(settings.current()));
		} },

		'POST /api/import/stop': { local: true, handler: async (req, res) => {
			await readJson(req);
			sendJson(res, 200, importer.stop());
		} },

		// The running version, shown next to the name.
		'GET /api/version': { handler: (req, res) => sendJson(res, 200, { version: currentVersion() }) },

		'GET /api/settings': { local: true, handler: async (req, res) => sendJson(res, 200, await settingsOut()) },

		// Files with exactly the same content (same hash) as another file. Only reported, never deleted.
		'GET /api/duplicates': { local: true, handler: (req, res) => sendJson(res, 200, store.duplicates()) },

		// Settings → Duplicates: check the folders, then (after the list was shown) move the extras aside.
		'POST /api/duplicates/scan': { local: true, handler: async (req, res) => {
			notWhileImporting();
			sendJson(res, 200, await dedupe.scan(settings.current()));
		} },
		// Settings → Start over: the map, file list, hashes, favourites and captions are emptied and the
		// web copies deleted; the database is copied to photomaps-data\backup\ first. Photos and videos,
		// and the folders in the settings, are not touched.
		'POST /api/start-over': { local: true, handler: async (req, res) => {
			const input = await readJson(req);
			if (input.confirm !== 'start over') throw new UserError('Confirm to start over.');
			notWhileImporting();
			const unlock = lock(paths.lock);
			try {
				const stamp = new Date().toISOString().replace(/[:.]/g, '-');
				const backup = path.join(path.dirname(paths.db), 'backup', `photomap-before-start-over-${stamp}.db`);
				store.reset(backup);
				await fsp.rm(paths.media, { recursive: true, force: true });
				await fsp.mkdir(paths.media, { recursive: true });
				importer.forget();
				cache = { generated: undefined, body: null };
				console.log(`start over: database emptied, backup in ${backup}`);
				sendJson(res, 200, { backup });
			} finally {
				unlock();
			}
		} },

		'POST /api/duplicates/move': { local: true, handler: async (req, res) => {
			notWhileImporting();
			const input = await readJson(req);
			const result = await dedupe.moveExtra(String(input.id || ''));
			// Load again, so the map and the duplicate list match the folders.
			const status = result.moved ? importer.start(settings.current()) : importer.status();
			sendJson(res, 200, { ...result, import: status });
		} },

		'PUT /api/settings': { local: true, handler: async (req, res) => {
			const input = await readJson(req);
			const photosDirs = await cleanFolders(input.photosDirs ?? [], 'Photo folders');
			const videosDirs = await cleanFolders(input.videosDirs ?? [], 'Video folders');
			settings.save({
				PHOTOS_DIR: photosDirs.join(','),
				VIDEOS_DIR: videosDirs.join(','),
				VIDEO_COPIES: input.videoCopies === false ? '0' : '1'
			});
			const status = input.load === false ? importer.status() : importer.start(settings.current());
			sendJson(res, 200, { settings: await settingsOut(), import: status });
		} },

		'GET /api/import/preview': (req, res) => sendJson(res, 200, importer.preview()),

		// "Import a disk": { sources: [dirs], photoDest, videoDest, byDate }. The destinations are made
		// if needed and become photo and video folders of the map; the disk itself is only read.
		'POST /api/copy': { local: true, handler: async (req, res) => {
			const input = await readJson(req);
			const sources = await cleanFolders(input.sources ?? [], 'Disk');
			if (!sources.length) throw new UserError('Choose the disk or folder to copy from.');
			const dest = async (value, label) => {
				const text = String(value ?? '').trim();
				if (!text) throw new UserError(`Choose where the ${label} should go.`);
				if (text.includes(',')) throw new UserError(`Folder names with a comma cannot be used: ${text}`);
				const abs = path.resolve(settings.expandHome(text));
				if (!path.isAbsolute(abs)) throw new UserError(`Give the full path of the folder: ${text}`);
				for (const src of sources) {
					if (within(abs, src)) throw new UserError(`The ${label} cannot go onto the disk they come from: ${abs}`);
				}
				await fsp.mkdir(abs, { recursive: true }).catch((err) => {
					throw new UserError(`Cannot make the folder ${abs}: ${err.code === 'EACCES' || err.code === 'EPERM' ? 'no permission' : err.message}`);
				});
				return abs;
			};
			const photoDest = await dest(input.photoDest, 'photos');
			const videoDest = await dest(input.videoDest, 'videos');
			const now = settings.current();
			const add = (list, dir) => (list.some((d) => within(dir, d)) ? list : [...list, dir]);
			settings.save({
				PHOTOS_DIR: add(now.photosDirs, photoDest).join(','),
				VIDEOS_DIR: add(now.videosDirs, videoDest).join(','),
				PHOTO_DEST: photoDest,
				VIDEO_DEST: videoDest,
				BY_DATE: input.byDate === false ? '0' : '1'
			});
			const copy = { sources, photoDest, videoDest, byDate: input.byDate !== false };
			sendJson(res, 202, importer.start(settings.current(), { copy }));
		} },

		'GET /api/count': { local: true, handler: async (req, res) => {
			const raw = new URL(req.url, 'http://localhost').searchParams.get('path');
			const dir = path.resolve(settings.expandHome(String(raw || '')));
			if (!raw || !(await isDir(dir))) throw new UserError(`Folder not found: ${raw}`);
			sendJson(res, 200, await countMedia(dir));
		} },

		'GET /api/updates': { local: true, handler: async (req, res) => {
			const signal = AbortSignal.timeout(20000);
			const [app, toolStatus] = await Promise.all([
				appUpdate(signal).catch((err) => ({ current: currentVersion(), error: err.message })),
				tools.status({ signal })
			]);
			sendJson(res, 200, { app, tools: toolStatus });
		} },

		'POST /api/tools/update': { local: true, handler: async (req, res) => {
			await readJson(req);
			sendJson(res, 202, importer.start(settings.current(), { updateTools: true }));
		} },

		'GET /api/folders': { local: true, handler: async (req, res) => {
			const raw = new URL(req.url, 'http://localhost').searchParams.get('path');
			if (!raw) return sendJson(res, 200, { shortcuts: await shortcuts() });
			const dir = path.resolve(settings.expandHome(raw));
			if (!path.isAbsolute(dir) || !(await isDir(dir))) throw new UserError(`Folder not found: ${raw}`);
			try {
				sendJson(res, 200, { ...(await listFolder(dir)), shortcuts: await shortcuts() });
			} catch (err) {
				throw new UserError(`Cannot open ${dir}: ${err.code === 'EACCES' || err.code === 'EPERM' ? 'no permission' : err.message}`);
			}
		} }
	};

	return async function api(req, res) {
		const url = new URL(req.url, 'http://localhost');
		const method = req.method === 'HEAD' ? 'GET' : req.method;
		try {
			const note = /^\/api\/notes\/([^/]+)$/.exec(url.pathname);
			if (note) {
				if (method !== 'PUT') return methodNotAllowed(res, 'PUT');
				if (!ID.test(note[1])) return sendJson(res, 400, { error: 'Bad photo id' }), true;
				if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Only the photo map page can change notes' }), true;
				const input = await readJson(req);
				const before = store.note(note[1]);
				const next = {
					fav: 'fav' in input ? input.fav === true : !!before.fav,
					caption: 'caption' in input ? cleanCaption(input.caption ?? '') : before.caption || ''
				};
				sendJson(res, 200, store.saveNote(note[1], next));
				return true;
			}

			const route = routes[`${method} ${url.pathname}`];
			if (!route) {
				const allowed = Object.keys(routes).filter((key) => key.endsWith(` ${url.pathname}`)).map((key) => key.split(' ')[0]);
				if (allowed.length) return methodNotAllowed(res, allowed.join(', '));
				return false;
			}
			const { local, handler } = typeof route === 'function' ? { local: false, handler: route } : route;
			if (local && !fromThisComputer(req)) {
				sendJson(res, 403, { error: 'Settings can only be changed in the photomaps app.' });
				return true;
			}
			if (method !== 'GET' && !sameOrigin(req)) {
				sendJson(res, 403, { error: 'Only the photo map page can do this' });
				return true;
			}
			await handler(req, res);
			return true;
		} catch (err) {
			if (err instanceof UserError) sendJson(res, 400, { error: err.message });
			else if (err.status) sendJson(res, err.status, { error: err.message });
			else throw err;
			return true;
		}
	};
}

function methodNotAllowed(res, allow) {
	res.setHeader('Allow', allow);
	sendJson(res, 405, { error: 'Method not allowed' });
	return true;
}

module.exports = { createApi };
