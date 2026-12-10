#!/usr/bin/env node
'use strict';

// Gives files the usual three-letter extension: .jpeg -> .jpg and .mpeg -> .mpg (IMG_1.JPEG ->
// IMG_1.JPG; the case is kept). Looks in the photo and video folders of .env.
//
//   npm run short-extensions               list what would be renamed; nothing changes
//   npm run short-extensions -- --apply    rename them
//
// A file is never overwritten: if the short name is already taken (in any case), it is left as
// it is. photomaps' database follows the new names, so nothing is read again, and every
// rename is added to data/moves.tsv. It does not run while an import runs.

require('../lib/env').loadEnv();
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { openDb } = require('../lib/db');
const { lock, skipDir, UserError } = require('../lib/importer');
const settings = require('../lib/settings');
const paths = require('../lib/paths');

const SHORT = { '.jpeg': '.jpg', '.mpeg': '.mpg' };
const apply = process.argv.includes('--apply');

function shortName(name) {
	const ext = path.extname(name);
	const short = SHORT[ext.toLowerCase()];
	if (!short) return null;
	// Keep the case of the extension: .JPEG -> .JPG, .jpeg -> .jpg, .Jpeg -> .Jpg
	const out = ext === ext.toUpperCase() ? short.toUpperCase() : ext[1] === ext[1].toUpperCase() ? '.' + short[1].toUpperCase() + short.slice(2) : short;
	return name.slice(0, -ext.length) + out;
}

async function main() {
	const { photosDirs, videosDirs } = settings.current();
	const roots = [...new Set([...photosDirs, ...videosDirs])];
	if (!roots.length) throw new UserError('No folders chosen. Set PHOTOS_DIR and VIDEOS_DIR in .env.');

	const renames = [];
	const taken = [];
	for (const root of roots) {
		const stack = [root];
		while (stack.length) {
			const dir = stack.pop();
			let entries;
			try {
				entries = await fsp.readdir(dir, { withFileTypes: true });
			} catch (err) {
				if (dir === root) throw new UserError(`Cannot open ${root}: ${err.message}`);
				console.error(`Skipped a folder that cannot be read: ${dir}`);
				continue;
			}
			const names = new Set(entries.map((e) => e.name.toLowerCase()));
			for (const entry of entries) {
				if (entry.isDirectory()) {
					if (!skipDir(entry.name)) stack.push(path.join(dir, entry.name));
					continue;
				}
				if (!entry.isFile() || entry.name.startsWith('.')) continue;
				const short = shortName(entry.name);
				if (!short) continue;
				const item = { from: path.join(dir, entry.name), to: path.join(dir, short) };
				if (names.has(short.toLowerCase())) taken.push(item);
				else {
					renames.push(item);
					names.add(short.toLowerCase());
				}
			}
		}
	}

	for (const { from, to } of renames) console.log(`${from}  ->  ${path.basename(to)}`);
	for (const { from, to } of taken) console.log(`left as it is (${path.basename(to)} is already there): ${from}`);
	if (!apply) {
		console.log(`\n${renames.length} file(s) would be renamed${taken.length ? `, ${taken.length} left as they are` : ''}. Nothing was changed; add --apply to rename them.`);
		return;
	}
	if (!renames.length) {
		console.log('Nothing to rename.');
		return;
	}

	const unlock = lock(paths.lock);   // no import at the same time
	const store = openDb(paths.db);
	const dropFile = store.db.prepare('DELETE FROM files WHERE path = ?');
	const dropHash = store.db.prepare('DELETE FROM hashes WHERE path = ?');
	const moveFile = store.db.prepare('UPDATE files SET path = ? WHERE path = ?');
	const moveHash = store.db.prepare('UPDATE hashes SET path = ? WHERE path = ?');
	const logFile = path.join(paths.DATA, 'moves.tsv');
	fs.mkdirSync(paths.DATA, { recursive: true });
	let done = 0;
	try {
		for (const { from, to } of renames) {
			// Checked again right before: rename would replace a file that appeared meanwhile.
			if (await fsp.lstat(to).then(() => true, () => false)) {
				console.log(`left as it is (${path.basename(to)} appeared meanwhile): ${from}`);
				continue;
			}
			try {
				await fsp.rename(from, to);
			} catch (err) {
				console.log(`could not rename ${from}: ${err.message}`);
				continue;
			}
			store.transaction(() => {
				dropFile.run(to);
				dropHash.run(to);
				moveFile.run(to, from);
				moveHash.run(to, from);
			});
			const size = fs.statSync(to).size;
			fs.appendFileSync(logFile, `${new Date().toISOString()}\t${from}\t${to}\t${size}\n`);
			done++;
		}
	} finally {
		store.close();
		unlock();
	}
	console.log(`\nRenamed ${done} file(s)${taken.length ? `, ${taken.length} left as they are` : ''}. The list is in ${logFile}. Run an import (or "Look for new photos") to show the new names on the map.`);
}

main().catch((err) => {
	console.error(err instanceof UserError ? err.message : err);
	process.exit(1);
});
