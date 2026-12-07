'use strict';

// Settings → Duplicates: finds files with exactly the same content in the photo and video folders,
// picks one copy to keep, and (only when asked, after the list was shown) moves the other copies to
// a "_photomaps-duplicates" folder inside the same photo or video folder. Nothing is deleted:
// check the moved files, then delete that folder yourself.
//
// Which copy is kept:
//   1. one in a named folder (Normandie, Barcelona) before one in a date folder (2026, 2026-03, No date)
//   2. the original name (IMG_2849.JPG) before "IMG_2849 (2).JPG", "copy of ...", "kopie" or a
//      random name like C1C60C28-4D01-....jpg
//   3. the shorter path, then alphabetical

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { within } = require('./importer');

const TRASH = '_photomaps-duplicates';

async function sha256(file) {
	const hash = createHash('sha256');
	for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
	return hash.digest('hex');
}

function score(file) {
	let s = 0;
	const folder = path.basename(path.dirname(file));
	if (/^\d{4}(-\d{2})?$/.test(folder) || folder === 'No date') s += 10;
	const stem = path.basename(file, path.extname(file));
	if (/\(\d+\)$|copy|kopie/i.test(stem)) s += 5;
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(stem)) s += 3;
	return s;
}

function byKeep(a, b) {
	return score(a) - score(b) || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

// The folders to check: photo and video folders and the "Import a disk" destinations,
// without one that is inside another.
function rootsOf(now) {
	const all = [...now.photosDirs, ...now.videosDirs, now.photoDest, now.videoDest].filter(Boolean).map((d) => path.resolve(d)).sort();
	const roots = [];
	for (const dir of all) {
		if (roots.some((r) => within(dir, r))) continue;
		roots.push(dir);
	}
	return roots;
}

function createDedupe({ walk }) {
	let last = null;   // the last scan, so "Move" acts on exactly what was shown

	async function scan(now) {
		const roots = [];
		for (const dir of rootsOf(now)) {
			if (await fsp.stat(dir).then((st) => st.isDirectory(), () => false)) roots.push(dir);
		}
		const found = new Map();
		const quiet = { log: () => {}, set detail(v) {}, set done(v) {} };
		for (const root of roots) await walk(root, found, quiet);

		// Only files with the same size as another file can be the same: only those are read.
		const bySize = new Map();
		for (const [file, f] of found) {
			if (!bySize.has(f.size)) bySize.set(f.size, []);
			bySize.get(f.size).push(file);
		}
		const byHash = new Map();
		let read = 0;
		for (const [size, files] of bySize) {
			if (files.length < 2) continue;
			for (const file of files) {
				const h = await sha256(file).catch(() => null);
				read++;
				if (!h) continue;
				if (!byHash.has(h)) byHash.set(h, { hash: h, size, files: [] });
				byHash.get(h).files.push(file);
			}
		}
		const groups = [...byHash.values()].filter((g) => g.files.length > 1).map((g) => {
			const files = g.files.sort(byKeep);
			return { hash: g.hash, size: g.size, keep: files[0], extra: files.slice(1) };
		}).sort((a, b) => b.extra.length * b.size - a.extra.length * a.size || (a.keep < b.keep ? -1 : 1));

		const extra = groups.reduce((n, g) => n + g.extra.length, 0);
		const bytes = groups.reduce((n, g) => n + g.extra.length * g.size, 0);
		last = { id: createHash('sha256').update(`${Date.now()}${Math.random()}`).digest('hex').slice(0, 16), roots, groups };
		return { id: last.id, roots, trashFolders: roots.map((r) => path.join(r, TRASH)), files: found.size, read, groups, extra, bytes, trash: TRASH };
	}

	// Moves the extra copies of the last scan. Each one is checked again first: it must still have
	// the same content as the copy that is kept, which must still be there.
	async function moveExtra(id) {
		if (!last || last.id !== id) throw Object.assign(new Error('The list is out of date. Check for duplicates again.'), { status: 409 });
		const done = { moved: 0, failed: [], trashFolders: new Set() };
		for (const group of last.groups) {
			const keepHash = await sha256(group.keep).catch(() => null);
			if (keepHash !== group.hash) {
				for (const file of group.extra) done.failed.push(`${file}: the copy to keep changed or is gone, so this one was left`);
				continue;
			}
			for (const file of group.extra) {
				try {
					if ((await sha256(file)) !== group.hash) throw new Error('it changed since the check');
					const root = last.roots.find((r) => file !== r && within(file, r));
					if (!root) throw new Error('it is not in a photo or video folder');
					const trash = path.join(root, TRASH);
					let to = path.join(trash, path.relative(root, file));
					const ext = path.extname(to);
					for (let n = 2; await fsp.stat(to).then(() => true, () => false); n++) {
						to = path.join(path.dirname(to), `${path.basename(file, ext)} (${n})${ext}`);
					}
					await fsp.mkdir(path.dirname(to), { recursive: true });
					await fsp.rename(file, to);
					done.moved++;
					done.trashFolders.add(trash);
				} catch (err) {
					done.failed.push(`${file}: ${err.message}`);
				}
			}
		}
		last = null;
		return { moved: done.moved, failed: done.failed, trashFolders: [...done.trashFolders] };
	}

	return { scan, moveExtra };
}

module.exports = { createDedupe, TRASH, score, byKeep };
