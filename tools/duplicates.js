#!/usr/bin/env node
'use strict';

// Lists files with exactly the same content (same BLAKE2b hash), as found by the last import:
//
//   npm run duplicates              one group per hash: size, then the paths
//   npm run duplicates -- --tsv     hash<TAB>size<TAB>path, one line per file (for other tools)
//
// Only lists them; nothing is deleted or moved.

const { openDb } = require('../lib/db');
const paths = require('../lib/paths');

const tsv = process.argv.includes('--tsv');
const store = openDb(paths.db);
const groups = store.duplicates();
store.close();

if (tsv) {
	for (const group of groups) for (const file of group.files) console.log(`${group.hash}\t${group.size}\t${file.path}`);
} else if (!groups.length) {
	console.log('No exact copies found. (Files are compared by content after an import.)');
} else {
	let extra = 0;
	for (const group of groups) {
		extra += group.files.length - 1;
		console.log(`${group.files.length} files, ${group.size} bytes, ${group.hash}`);
		for (const file of group.files) console.log(`  ${file.path}`);
	}
	console.log(`\n${groups.length} groups, ${extra} files are exact copies of another one. Nothing was changed.`);
}
