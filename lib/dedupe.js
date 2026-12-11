'use strict';

// Settings → Duplicates: files with exactly the same content (the same BLAKE2b hash, as found by the
// last import) in the photo and video folders. For each, one copy is kept; only when asked, after
// the list was shown, the other copies are moved to a "_photomaps-duplicates" folder inside the same
// photo or video folder. Nothing is deleted: check the moved files, then delete that folder yourself.
// Before a copy is moved, both it and the copy that is kept are hashed again: it is only moved when
// the two are still exactly the same. Every move is written to data/moves.tsv.
//
// Which copy is kept:
//   0. half of a Live Photo (a photo and a video with the same name in the same folder), so the
//      pair stays together
//   1. one in a named folder (Normandie, Barcelona) before one in a date folder (2026, 2026-03,
//      2010-unknown-month, No date), and not in a folder for copies or outtakes (dubbels,
//      duplicates, copies, _Outs)
//   2. the original name (IMG_2849.JPG) before "IMG_2849 (2).JPG", "copy of ...", "kopie" or a
//      random name like C1C60C28-4D01-....jpg
//   3. the shorter path, then alphabetical

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { within, hashOne, mediaType, walk, TRASH } = require('./importer');

function score(file, live = new Set()) {
	let s = live.has(file) ? -20 : 0;
	const folder = path.basename(path.dirname(file));
	if (/^\d{4}(-(\d{2}|unknown-month))?$/i.test(folder) || folder === 'No date') s += 10;
	const folders = path.dirname(file).split(/[\\/]/);
	if (folders.some((f) => /^(dubbels?|duplicates?|doubles?|copies|kopie[ës]?|_?outs?)$/i.test(f))) s += 15;
	const stem = path.basename(file, path.extname(file));
	if (/\(\d+\)$|copy|kopie/i.test(stem)) s += 5;
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(stem)) s += 3;
	return s;
}

function byKeep(a, b, live) {
	return score(a, live) - score(b, live) || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

// Is file half of a Live Photo: a photo with a video of the same name next to it, or the other way round?
const stem = (file) => path.join(path.dirname(file), path.parse(file).name).toLowerCase();
async function livePhotoHalves(files) {
	const live = new Set();
	const listed = new Map();   // folder -> Map(stem -> Set of types)
	for (const file of files) {
		const dir = path.dirname(file);
		if (!listed.has(dir)) {
			const stems = new Map();
			for (const name of await fsp.readdir(dir).catch(() => [])) {
				const type = mediaType(name);
				if (!type) continue;
				const key = stem(path.join(dir, name));
				if (!stems.has(key)) stems.set(key, new Set());
				stems.get(key).add(type);
			}
			listed.set(dir, stems);
		}
		const other = mediaType(file) === 'photo' ? 'video' : 'photo';
		if (listed.get(dir).get(stem(file))?.has(other)) live.add(file);
	}
	return live;
}

// The photo and video folders, without one that is inside another.
function rootsOf(now) {
	const roots = [];
	for (const dir of [...now.photosDirs, ...now.videosDirs].map((d) => path.resolve(d)).sort()) {
		if (!roots.some((r) => within(dir, r))) roots.push(dir);
	}
	return roots;
}

function createDedupe({ store, paths }) {
	let last = null;   // the last scan, so "Move" acts on exactly what was shown

	async function scan(now) {
		const roots = [];
		for (const dir of rootsOf(now)) {
			if (await fsp.stat(dir).then((st) => st.isDirectory(), () => false)) roots.push(dir);
		}
		const groups = [];
		for (const group of store.duplicates()) {
			// Only files that are still there, with the size the import saw, in a folder of the map.
			const files = [];
			for (const { path: file } of group.files) {
				if (!roots.some((r) => within(file, r))) continue;
				const st = await fsp.stat(file).catch(() => null);
				if (st && st.isFile() && st.size === group.size) files.push(file);
			}
			if (files.length < 2) continue;
			const live = await livePhotoHalves(files);
			files.sort((a, b) => byKeep(a, b, live));
			groups.push({ hash: group.hash, size: group.size, keep: files[0], extra: files.slice(1) });
		}
		groups.sort((a, b) => b.extra.length * b.size - a.extra.length * a.size || (a.keep < b.keep ? -1 : 1));
		const extra = groups.reduce((n, g) => n + g.extra.length, 0);
		const bytes = groups.reduce((n, g) => n + g.extra.length * g.size, 0);
		last = { id: randomBytes(8).toString('hex'), roots, groups };
		return { id: last.id, roots, trashFolders: roots.map((r) => path.join(r, TRASH)), files: store.db.prepare('SELECT count(*) AS n FROM files').get().n, groups, extra, bytes, trash: TRASH };
	}

	// Moves the extra copies of the last scan, each only after hashing it and the kept copy again.
	async function moveExtra(id) {
		if (!last || last.id !== id) throw Object.assign(new Error('The list is out of date. Check for duplicates again.'), { status: 409 });
		const { roots, groups } = last;
		last = null;
		const logFile = path.join(path.dirname(paths.db), 'moves.tsv');
		const done = { moved: 0, failed: [], trashFolders: new Set() };
		for (const group of groups) {
			const keepHash = await hashOne(group.keep).catch(() => null);
			if (keepHash !== group.hash) {
				for (const file of group.extra) done.failed.push(`${file}: the copy to keep changed or is gone, so this one was left`);
				continue;
			}
			for (const file of group.extra) {
				try {
					if ((await hashOne(file)) !== group.hash) throw new Error('it is not exactly the same as the copy that is kept (any more)');
					const root = roots.find((r) => file !== r && within(file, r));
					if (!root) throw new Error('it is not in a photo or video folder');
					const trash = path.join(root, TRASH);
					let to = path.join(trash, path.relative(root, file));
					const ext = path.extname(to);
					for (let n = 2; await fsp.lstat(to).then(() => true, () => false); n++) {
						to = path.join(path.dirname(to), `${path.basename(file, ext)} (${n})${ext}`);
					}
					await fsp.mkdir(path.dirname(to), { recursive: true });
					// A rename within the same photo or video folder: never a copy, never an overwrite.
					await fsp.rename(file, to);
					fs.appendFileSync(logFile, `${new Date().toISOString()}\t${file}\t${to}\t${group.size}\tduplicate of ${group.keep}\n`);
					done.moved++;
					done.trashFolders.add(trash);
				} catch (err) {
					done.failed.push(`${file}: ${err.message}`);
				}
			}
		}
		return { moved: done.moved, failed: done.failed, trashFolders: [...done.trashFolders] };
	}

	// How many photos and videos in the folders are new, changed or gone since the last load.
	// The duplicate list comes from the hashes of the last load, so then it would miss copies.
	async function changedSinceLoad(now) {
		const roots = [];
		for (const dir of rootsOf(now)) {
			if (await fsp.stat(dir).then((st) => st.isDirectory(), () => false)) roots.push(dir);
		}
		const found = new Map();
		const quiet = { log: () => {}, set detail(v) {}, set done(v) {} };
		for (const root of roots) await walk(root, found, quiet);
		let changed = 0;
		const known = new Set();
		for (const row of store.db.prepare('SELECT path, size, mtime FROM files').all()) {
			if (!roots.some((r) => within(row.path, r))) continue;
			known.add(row.path);
			const f = found.get(row.path);
			if (!f || f.size !== row.size || Math.abs(f.mtime - row.mtime) > 2000) changed++;
		}
		for (const file of found.keys()) if (!known.has(file)) changed++;
		return changed;
	}

	return { scan, moveExtra, changedSinceLoad };
}

module.exports = { createDedupe, score, byKeep };
