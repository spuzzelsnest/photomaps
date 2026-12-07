'use strict';

// "Import a disk": copies the photos and videos from a disk (or any folder) to the photo and
// video folders on this computer. The disk is only read. Photos go to the photo folder and
// videos to the video folder, either sorted by date (2024/2024-07/IMG_1234.JPG) or in the same
// folders as on the disk (DiskName/Holiday/IMG_1234.JPG).
//
// A file that is already there (same name and size) is skipped, so importing the same disk twice
// copies nothing new. A different file with the same name gets " (2)", " (3)", ... added.
// Copies are written to a temporary name first and keep the original's date.

const fsp = require('node:fs/promises');
const path = require('node:path');

const BATCH = 200;

function dateFolder(taken, mtime) {
	const m = /^(\d{4})[-:](\d{2})/.exec(String(taken || ''));
	if (m && m[1] > '1970') return path.join(m[1], `${m[1]}-${m[2]}`);
	const d = new Date(mtime);
	if (Number.isFinite(d.getTime()) && d.getFullYear() > 1970) {
		const y = String(d.getFullYear());
		return path.join(y, `${y}-${String(d.getMonth() + 1).padStart(2, '0')}`);
	}
	return 'No date';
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

async function copyOne(from, to, mtime) {
	await fsp.mkdir(path.dirname(to), { recursive: true });
	const tmp = `${to}.photomaps-copy`;
	try {
		await fsp.copyFile(from, tmp);
		await fsp.utimes(tmp, new Date(), new Date(mtime));
		await fsp.rename(tmp, to);
	} finally {
		await fsp.rm(tmp, { force: true });
	}
}

// opts: { sources: [dirs], photoDest, videoDest, byDate }
// helpers from the importer: walk, exiftool, mediaType.
async function copyFromDisk(opts, helpers, job, signal) {
	const { walk, exiftool, mediaType } = helpers;
	const found = new Map();
	job.phase = 'copy';
	job.done = 0;
	job.total = 0;
	for (const root of opts.sources) await walk(root, found, job, signal);
	if (!found.size) throw new helpers.UserError('No photos or videos found on the disk you chose. Nothing was copied.');

	// The date each photo was taken, to sort by.
	const taken = new Map();
	if (opts.byDate) {
		const files = [...found.keys()];
		job.detail = 'Reading dates';
		job.total = files.length;
		job.done = 0;
		for (let i = 0; i < files.length; i += BATCH) {
			signal?.throwIfAborted();
			const records = await exiftool(files.slice(i, i + BATCH), signal, ['-DateTimeOriginal', '-CreateDate']);
			for (const r of records) taken.set(r.SourceFile, r.DateTimeOriginal || r.CreateDate || '');
			job.done = Math.min(files.length, i + BATCH);
		}
	}

	let bytes = 0;
	for (const f of found.values()) bytes += f.size;
	job.unit = 'bytes';
	job.total = bytes;
	job.done = 0;
	const result = { copied: 0, skipped: 0, failed: 0, photos: 0, videos: 0 };
	for (const [file, f] of found) {
		signal?.throwIfAborted();
		const type = mediaType(file);
		const dest = type === 'video' ? opts.videoDest : opts.photoDest;
		const rel = path.relative(f.root, path.dirname(file));
		const sub = opts.byDate
			? dateFolder(taken.get(file), f.mtime)
			: path.join(path.basename(f.root) || 'Disk', rel);
		job.detail = path.join(path.basename(f.root) || f.root, rel, path.basename(file));
		try {
			const target = await targetFor(path.join(dest, sub), path.basename(file), f.size, file);
			if (target.exists) result.skipped++;
			else {
				await copyOne(file, target.file, f.mtime);
				result.copied++;
				result[type === 'video' ? 'videos' : 'photos']++;
			}
		} catch (err) {
			if (signal?.aborted) throw err;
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
