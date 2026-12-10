#!/usr/bin/env node
'use strict';

// Fills photomaps' hash list from a list you already have, so the next import does not
// have to read those files again to hash them:
//
//   npm run import-hashes -- LIST.tsv FOLDER
//
// LIST.tsv has one file per line: relative path<TAB>size<TAB>BLAKE2b hash (20 bytes, hex), as
// made by photoSort (nas_hashall.py, hashlib.blake2b(digest_size=20)). Paths are relative to FOLDER.
// A hash is only used for a file that is there with exactly the same size; anything else is
// hashed again by the import. Nothing is read or changed in FOLDER except file sizes.

const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../lib/db');
const paths = require('../lib/paths');

const [list, folder] = process.argv.slice(2);
if (!list || !folder) {
	console.error('Usage: npm run import-hashes -- LIST.tsv FOLDER');
	process.exit(1);
}
const root = path.resolve(folder);
if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
	console.error(`Not a folder: ${root}`);
	process.exit(1);
}

const store = openDb(paths.db);
const put = store.db.prepare('INSERT OR REPLACE INTO hashes (path, size, mtime, hash) VALUES (?, ?, NULL, ?)');
const lines = fs.readFileSync(list, 'utf8').split('\n');
let used = 0;
let missing = 0;
let otherSize = 0;
let bad = 0;
store.transaction(() => {
	for (const line of lines) {
		if (!line.trim()) continue;
		const [rel, size, hash] = line.split('\t');
		if (!rel || !/^\d+$/.test(size || '') || !/^[0-9a-f]{40}$/.test(hash || '') || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
			bad++;
			continue;
		}
		const file = path.join(root, rel);
		const stat = fs.statSync(file, { throwIfNoEntry: false });
		if (!stat) { missing++; continue; }
		if (stat.size !== Number(size)) { otherSize++; continue; }
		put.run(file, stat.size, hash);
		used++;
	}
});
store.close();
console.log(`${used} hashes taken over. Not used: ${missing} files not found, ${otherSize} with another size, ${bad} lines not understood.`);
