#!/usr/bin/env node
'use strict';

// Loads the photos and videos of the folders in .env into photomaps, from the command line:
//
//   npm run import
//
// The same as "Save and load" on the settings screen. Can run while the server runs;
// reload the page afterwards.

require('../lib/env').loadEnv();
const { openDb } = require('../lib/db');
const { createImporter, UserError } = require('../lib/importer');
const settings = require('../lib/settings');

const paths = require('../lib/paths');

const store = openDb(paths.db);
const importer = createImporter(store, paths);
const current = settings.current();
if (!current.photosDirs.length && !current.videosDirs.length) {
	console.error('No folders chosen. Set PHOTOS_DIR and VIDEOS_DIR in .env (cp .env.example .env), or use the settings screen.');
	process.exit(1);
}

let status;
try {
	status = importer.start(current);
} catch (err) {
	console.error(err instanceof UserError ? err.message : err);
	process.exit(1);
}
process.on('SIGINT', () => importer.stop());

let lastLine = '';
const timer = setInterval(() => {
	status = importer.status();
	const phase = status.phases.find((p) => p.id === status.phase);
	const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;
	const count = !status.total ? (status.done ? ` ${status.done}` : '')
		: status.unit === 'bytes' ? ` ${gb(status.done)}/${gb(status.total)}` : ` ${status.done}/${status.total}`;
	const line = `${phase ? phase.label : status.phase}${count}`;
	if (line !== lastLine && status.state === 'running') {
		process.stdout.write(`${line}\n`);
		lastLine = line;
	}
	if (status.state !== 'running') {
		clearInterval(timer);
		store.close();
		if (status.state === 'done') {
			const s = status.summary;
			console.log(`Done in ${status.elapsed}s: ${s.added} added, ${s.removed} removed, ${s.total} on the map, ${s.trips} trips${s.recognised ? `, ${s.recognised} found again at a new place` : ''}${s.moved ? `, ${s.moved} moved to their own folder` : ''}${s.skipped ? `, ${s.skipped} skipped` : ''}.`);
			if (s.duplicates) console.log(`${s.duplicates} files are exact copies of another file: npm run duplicates lists them.`);
		} else {
			console.error(status.error);
			process.exitCode = 1;
		}
	}
}, 1000);
