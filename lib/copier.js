'use strict';

// "Import a disk": copies the photos and videos from a disk (or any folder) to the photo and
// video folders on this computer. The disk is only read. Photos go to the photo folder and
// videos to the video folder, either sorted by date (2024/2024-07/IMG_1234.JPG) or in the same
// folders as on the disk (DiskName/Holiday/IMG_1234.JPG).
//
// A file that is already there (same name, size and content) is skipped, so importing the same disk twice
// copies nothing new. A different file with the same name gets " (2)", " (3)", ... added.
// Copies are written to a temporary name first and keep the original's date.
//
// Before copying, the disk is checked for duplicates: the same photo more than once on the disk
// (also under another name), and photos that are already in the destination under another name.
// Duplicates are not copied, so the destination holds every photo and video only once; they are
// listed in the notes and counted in the summary.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { createBLAKE2b } = require('./vendor/hash-wasm/blake2b.umd.min.js');

const { DATE_TAGS, sortDate, folderConsensus } = require('./dates');

const BATCH = 200;
const SOURCE_TEXT = {
	DateTimeOriginal: 'the camera\'s date taken (DateTimeOriginal)',
	DateCreated: 'the date created saved by a photo app (XMP/IPTC)',
	CreateDate: 'the creation date (CreateDate)',
	MediaCreateDate: 'the video\'s media date',
	TrackCreateDate: 'the video\'s track date',
	GPSDateTime: 'the GPS time',
	'file name': 'the date in the file name',
	'folder name': 'a year (and month) in the folder name',
	'folder name, scan': 'a year in the folder name (the date inside looked like a scan date)',
	'folder': 'the month or year most photos in the same folder have',
	'file date': 'the file\'s modified date (a guess: no date inside the file)',
	none: 'no date at all (folder "No date")'
};

// The year and month folder for a date from lib/dates.js ('YYYY-MM-DD ...', or 'YYYY-00' for a year
// only), or 'No date'.
function dateFolder(taken) {
	const m = /^(\d{4})-(\d{2})/.exec(String(taken || ''));
	return m ? path.join(m[1], `${m[1]}-${m[2]}`) : 'No date';
}

async function sizeOf(file) {
	return fsp.stat(file).then((s) => (s.isFile() ? s.size : -1), () => null);
}

// Are two files of the same size byte for byte the same? Read side by side, stops at the first difference.
async function sameContent(a, b) {
	const [fa, fb] = await Promise.all([fsp.open(a, 'r'), fsp.open(b, 'r')]);
	try {
		const size = 1 << 20;
		const ba = Buffer.alloc(size);
		const bb = Buffer.alloc(size);
		for (let pos = 0; ; pos += size) {
			const [ra, rb] = await Promise.all([fa.read(ba, 0, size, pos), fb.read(bb, 0, size, pos)]);
			if (ra.bytesRead !== rb.bytesRead) return false;
			if (!ra.bytesRead) return true;
			if (!ba.subarray(0, ra.bytesRead).equals(bb.subarray(0, rb.bytesRead))) return false;
		}
	} finally {
		await Promise.all([fa.close(), fb.close()]);
	}
}

// A free target name: the file itself when it is the same (same size and content), else name (2).ext, ...
// Two different photos can have the same name and size (two cameras both at IMG_0001.JPG), so a
// file of the same size is only skipped when its content is the same too.
// The name a file in the destination was copied under, without the " (2)" this copier adds when
// another photo already had that name: "IMG_101 (2).JPG" was copied from "IMG_101.JPG".
function copiedName(file) {
	const base = path.basename(file);
	const ext = path.extname(base);
	return (base.slice(0, base.length - ext.length).replace(/ \(\d+\)$/, '') + ext).toLowerCase();
}

async function targetFor(dir, name, size, source) {
	const ext = path.extname(name);
	const stem = name.slice(0, name.length - ext.length);
	for (let n = 1; n < 1000; n++) {
		const candidate = path.join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
		const there = await sizeOf(candidate);
		if (there === null) return { file: candidate, exists: false };
		if (there === size && (!source || await sameContent(source, candidate))) return { file: candidate, exists: true };
	}
	throw new Error(`too many files named ${name} in ${dir}`);
}

async function sha256(file, signal) {
	const hash = createHash('sha256');
	for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
	return hash.digest('hex');
}

const MAX_LISTED = 25;

// Duplicates among the disk's files (found) and between the disk and the destination folders.
// Only files with the same size as another file are read, so this is quick.
async function findDuplicates(found, destDirs, helpers, job, signal) {
	const { walk } = helpers;
	const there = new Map();
	for (const dir of destDirs) {
		if (await fsp.stat(dir).then((st) => st.isDirectory(), () => false)) {
			await walk(dir, there, { log: () => {}, set detail(v) {}, set done(v) {} }, signal);
		}
	}
	const bySize = new Map();
	const add = (file, size, onDisk) => {
		if (!bySize.has(size)) bySize.set(size, []);
		bySize.get(size).push({ file, onDisk });
	};
	for (const [file, f] of found) add(file, f.size, true);
	for (const [file, f] of there) if (!found.has(file)) add(file, f.size, false);
	const toRead = [];
	for (const list of bySize.values()) if (list.length > 1 && list.some((x) => x.onDisk)) toRead.push(...list);

	job.detail = 'Checking for duplicates';
	job.total = toRead.length;
	job.done = 0;
	const byHash = new Map();
	for (const entry of toRead) {
		signal?.throwIfAborted();
		try {
			const h = await sha256(entry.file, signal);
			if (!byHash.has(h)) byHash.set(h, []);
			byHash.get(h).push(entry);
		} catch (err) {
			if (signal?.aborted) throw err;
		}
		job.done++;
	}

	const show = (file) => {
		const f = found.get(file);
		return f ? path.join(path.basename(f.root) || f.root, path.relative(f.root, file)) : file;
	};
	const onDisk = [];        // groups of disk files with the same content
	const elsewhere = [];     // [disk file, file already in the destination] under another name
	const skip = new Map();   // disk file -> { of: the file it is the same as, copiedBefore }; not copied
	for (const group of byHash.values()) {
		const disk = group.filter((x) => x.onDisk).map((x) => x.file).sort();
		const local = group.filter((x) => !x.onDisk).map((x) => x.file);
		if (local.length) {
			// Already in the destination: none of them is copied. Same content under the same name is
			// just a photo that was copied before, so only other names are reported.
			for (const file of disk) {
				const name = path.basename(file).toLowerCase();
				const same = local.find((l) => copiedName(l) === name);
				if (!same) elsewhere.push([file, local[0]]);
				skip.set(file, { of: same || local[0], copiedBefore: !!same });
			}
		} else {
			// Only on the disk: the first one is copied, the others not. (A group that is already in the
			// destination is reported once, under "already in the destination", not here too.)
			if (disk.length > 1) onDisk.push(disk);
			for (const file of disk.slice(1)) skip.set(file, { of: disk[0], copiedBefore: false });
		}
	}

	const extra = onDisk.reduce((n, g) => n + g.length - 1, 0);
	if (onDisk.length) {
		job.log(`Duplicates on the disk: ${extra} photo(s) or video(s) are there more than once (same content). Each is copied only once.`);
		for (const group of onDisk.slice(0, MAX_LISTED)) job.log(`  Same file: ${group.map(show).join('  =  ')}`);
		if (onDisk.length > MAX_LISTED) job.log(`  … and ${onDisk.length - MAX_LISTED} more.`);
	}
	if (elsewhere.length) {
		job.log(`Already in the destination under another name: ${elsewhere.length} photo(s) or video(s). They are not copied again.`);
		for (const [file, local] of elsewhere.slice(0, MAX_LISTED)) job.log(`  ${show(file)}  =  ${local}`);
		if (elsewhere.length > MAX_LISTED) job.log(`  … and ${elsewhere.length - MAX_LISTED} more.`);
	}
	job.detail = '';
	return { onDisk: extra, groups: onDisk.length, alreadyThere: elsewhere.length, skip };
}

// Copies a file and hashes it on the way (the same BLAKE2b as the import), so the import does not
// have to read the copy again. Returns the hash.
async function copyOne(from, to, mtime, signal) {
	await fsp.mkdir(path.dirname(to), { recursive: true });
	const tmp = `${to}.photomaps-copy`;
	const hash = await createBLAKE2b(160);
	try {
		await pipeline(
			fs.createReadStream(from, { highWaterMark: 1 << 20 }),
			async function* (source) {
				for await (const chunk of source) {
					hash.update(chunk);
					yield chunk;
				}
			},
			fs.createWriteStream(tmp),
			{ signal }
		);
		await fsp.utimes(tmp, new Date(), new Date(mtime));
		await fsp.rename(tmp, to);
		return hash.digest('hex');
	} finally {
		await fsp.rm(tmp, { force: true });
	}
}

// opts: { sources: [dirs], photoDest, videoDest, byDate }
// helpers from the importer: walk, exiftool, mediaType, and saveHash(file, size, mtime, hash),
// which keeps the hash of each copy for the import that follows.
async function copyFromDisk(opts, helpers, job, signal) {
	const { walk, exiftool, mediaType, saveHash } = helpers;
	const found = new Map();
	job.phase = 'copy';
	job.done = 0;
	job.total = 0;
	for (const root of opts.sources) await walk(root, found, job, signal);
	if (!found.size) throw new helpers.UserError('No photos or videos found on the disk you chose. Nothing was copied.');

	// Check first: duplicates on the disk, and photos already on this computer under another name.
	const duplicates = await findDuplicates(found, [...new Set([opts.photoDest, opts.videoDest])], helpers, job, signal);

	// The date each photo was taken, to sort by (the rules are in lib/dates.js).
	const taken = new Map();     // file -> 'YYYY-MM-DD HH:MM:SS' or ''
	if (opts.byDate) {
		const files = [...found.keys()].filter((file) => !duplicates.skip.has(file));
		job.detail = 'Reading dates';
		job.total = files.length;
		job.done = 0;
		const records = new Map();
		// Several exiftool runs at once: each spends much of its time waiting for the disk.
		let next = 0;
		const reader = async () => {
			for (let i = next; i < files.length; i = next) {
				next += BATCH;
				signal?.throwIfAborted();
				const batch = files.slice(i, i + BATCH);
				for (const r of await exiftool(batch, signal, [...DATE_TAGS, '-Make', '-Model'])) records.set(r.SourceFile, r);
				job.done += batch.length;
			}
		};
		await Promise.all(Array.from({ length: Math.max(1, Math.min(4, os.cpus().length)) }, reader));
		// The folders a file is in on the disk, from the disk's own name down: their names can hold a year.
		const foldersOf = (file) => {
			const f = found.get(file);
			const rel = path.relative(f.root, path.dirname(file));
			return [path.basename(f.root), ...(rel ? rel.split(path.sep) : [])];
		};
		const picked = new Map();   // file -> { taken, source }
		const byDir = new Map();    // folder -> believable dates of its files
		for (const file of files) {
			const p = sortDate(records.get(file) || {}, file, foldersOf(file), found.get(file).mtime);
			picked.set(file, p);
			if (p.taken && !['file date', 'none', 'folder name', 'folder name, scan'].includes(p.source)) {
				const dir = path.dirname(file);
				if (!byDir.has(dir)) byDir.set(dir, []);
				byDir.get(dir).push(p.taken);
			}
		}
		// No better date than the file's own: go with what most photos in the same folder have.
		const consensus = new Map();
		for (const [dir, dates] of byDir) consensus.set(dir, folderConsensus(dates));
		const sources = new Map();
		for (const file of files) {
			let { taken: when, source } = picked.get(file);
			if (source === 'file date' || source === 'none') {
				const c = consensus.get(path.dirname(file));
				if (c) { when = c; source = 'folder'; }
			}
			taken.set(file, when);
			sources.set(source, (sources.get(source) || 0) + 1);
		}
		// Which rule gave the dates, so a surprising folder can be explained.
		const order = [...Object.keys(SOURCE_TEXT)].filter((k) => sources.has(k));
		// Nothing new to sort (all already there): no note.
		if (order.length) job.log(`Sorted by year and month using: ${order.map((k) => `${sources.get(k)} × ${SOURCE_TEXT[k]}`).join('; ')}.`);
	}

	let bytes = 0;
	for (const f of found.values()) bytes += f.size;
	job.unit = 'bytes';
	job.total = bytes;
	job.done = 0;
	const { skip, ...duplicateCounts } = duplicates;
	const result = { copied: 0, skipped: 0, duplicatesSkipped: 0, failed: 0, photos: 0, videos: 0, duplicates: duplicateCounts };
	for (const [file, f] of found) {
		signal?.throwIfAborted();
		const type = mediaType(file);
		const dest = type === 'video' ? opts.videoDest : opts.photoDest;
		const rel = path.relative(f.root, path.dirname(file));
		const sub = opts.byDate
			? dateFolder(taken.get(file))
			: path.join(path.basename(f.root) || 'Disk', rel);
		job.detail = path.join(path.basename(f.root) || f.root, rel, path.basename(file));
		if (skip.has(file)) {
			// The same content is already in the destination, or is copied from elsewhere on the disk.
			if (skip.get(file).copiedBefore) result.skipped++;
			else result.duplicatesSkipped++;
			job.done += f.size;
			continue;
		}
		try {
			const target = await targetFor(path.join(dest, sub), path.basename(file), f.size, file);
			if (target.exists) result.skipped++;
			else {
				const hash = await copyOne(file, target.file, f.mtime, signal);
				// The import finds the copy by its own size and time, as it is on this computer.
				const st = await fsp.stat(target.file);
				saveHash?.(target.file, st.size, Math.round(st.mtimeMs), hash);
				result.copied++;
				result[type === 'video' ? 'videos' : 'photos']++;
			}
		} catch (err) {
			if (signal?.aborted) throw err;
			// The disk was unplugged, or the destination drive is gone: stop instead of failing every file.
			const isDirectory = (dir) => fsp.stat(dir).then((st) => st.isDirectory(), () => false);
			if (!(await isDirectory(f.root))) {
				throw new helpers.UserError(`The disk ${f.root} cannot be reached any more. Is it still connected? Copying stopped after ${result.copied} file(s); start again to copy the rest.`);
			}
			if (!(await isDirectory(dest))) {
				throw new helpers.UserError(`The folder ${dest} cannot be reached any more. Is the drive still connected? Copying stopped after ${result.copied} file(s); start again to copy the rest.`);
			}
			result.failed++;
			job.log(`Could not copy ${file}: ${err.message}`);
		}
		job.done += f.size;
	}
	delete job.unit;
	job.detail = '';
	// Shown in the summary when loading is done; only failures go into the notes.
	if (result.failed) job.log(`${result.failed} file(s) could not be copied from the disk.`);
	return result;
}

module.exports = { copyFromDisk, dateFolder, targetFor };
