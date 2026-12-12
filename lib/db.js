'use strict';

// The photo map's database: one SQLite file (data/photomap.db, ignored by git), using the
// SQLite that comes with Node.js (node:sqlite, Node 22.13 or newer).
//
//   items  one row per photo or video on the map; data holds what the page shows (JSON)
//   files  every media file found in your folders, with size, time and content hash, so a new
//          scan only reads files that are new or changed; item_id is empty for files without a location
//   hashes content hashes (BLAKE2b, 20 bytes) by path, kept as soon as they are made, so a stopped
//          run does not hash a file twice; also filled from a list (tools/import-hashes.js)
//   notes  favourites and captions
//   meta   trips, homes and when the map last changed

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
	path TEXT PRIMARY KEY,
	size INTEGER NOT NULL,
	mtime INTEGER NOT NULL,
	item_id TEXT
);
CREATE INDEX IF NOT EXISTS files_item ON files (item_id);
CREATE TABLE IF NOT EXISTS hashes (
	path TEXT PRIMARY KEY,
	size INTEGER NOT NULL,
	mtime INTEGER,
	hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
	id TEXT PRIMARY KEY,
	fav INTEGER NOT NULL DEFAULT 0,
	caption TEXT NOT NULL DEFAULT '',
	updated TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

const TABLES = ['items', 'files', 'hashes', 'notes', 'meta'];

// How many photos and videos a backup holds (null when it cannot be read).
function backupItems(file) {
	try {
		const old = new DatabaseSync(file, { readOnly: true });
		try { return old.prepare('SELECT count(*) AS n FROM items').get().n; } finally { old.close(); }
	} catch {
		return null;
	}
}

function openDb(file) {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(file);
	fs.chmodSync(file, 0o600);
	db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
	db.exec(SCHEMA);
	// Databases made before content hashes: add the column.
	if (!db.prepare('PRAGMA table_info(files)').all().some((col) => col.name === 'hash')) {
		db.exec('ALTER TABLE files ADD COLUMN hash TEXT');
	}
	db.exec('CREATE INDEX IF NOT EXISTS files_hash ON files (hash)');

	const q = {
		allItems: db.prepare('SELECT data FROM items'),
		countItems: db.prepare('SELECT count(*) AS n FROM items'),
		// Items with a location (on the map); the others are under "No location".
		countPlaced: db.prepare("SELECT count(*) AS n FROM items WHERE json_extract(data, '$.lat') IS NOT NULL"),
		getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
		setMeta: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
		allNotes: db.prepare('SELECT id, fav, caption, updated FROM notes'),
		getNote: db.prepare('SELECT id, fav, caption, updated FROM notes WHERE id = ?'),
		putNote: db.prepare(`INSERT INTO notes (id, fav, caption, updated) VALUES (?, ?, ?, ?)
			ON CONFLICT (id) DO UPDATE SET fav = excluded.fav, caption = excluded.caption, updated = excluded.updated`),
		deleteNote: db.prepare('DELETE FROM notes WHERE id = ?')
	};

	function transaction(fn) {
		db.exec('BEGIN IMMEDIATE');
		try {
			const result = fn();
			db.exec('COMMIT');
			return result;
		} catch (err) {
			db.exec('ROLLBACK');
			throw err;
		}
	}

	function meta(key, fallback = null) {
		const row = q.getMeta.get(key);
		if (!row) return fallback;
		try {
			return JSON.parse(row.value);
		} catch {
			return fallback;
		}
	}

	function setMeta(key, value) {
		q.setMeta.run(key, JSON.stringify(value));
	}

	function noteOut(row) {
		const note = {};
		if (row.fav) note.fav = true;
		if (row.caption) note.caption = row.caption;
		if (row.updated) note.updated = row.updated;
		return note;
	}

	return {
		db,
		transaction,
		meta,
		setMeta,
		itemCount: () => q.countItems.get().n,
		placedCount: () => q.countPlaced.get().n,
		items: () => q.allItems.all().map((row) => JSON.parse(row.data)),
		notes() {
			const out = {};
			for (const row of q.allNotes.all()) out[row.id] = noteOut(row);
			return out;
		},
		note(id) {
			const row = q.getNote.get(id);
			return row ? noteOut(row) : {};
		},
		saveNote(id, { fav, caption }) {
			if (!fav && !caption) {
				q.deleteNote.run(id);
				return {};
			}
			q.putNote.run(id, fav ? 1 : 0, caption || '', new Date().toISOString());
			return this.note(id);
		},
		// Files with the same content (hash) as another file: [{ hash, size, files: [{ path, item_id }] }]
		duplicates() {
			const rows = db.prepare(`SELECT hash, size, path, item_id FROM files WHERE hash IN
				(SELECT hash FROM files WHERE hash IS NOT NULL GROUP BY hash HAVING count(*) > 1)
				ORDER BY size DESC, hash, path`).all();
			const groups = [];
			for (const row of rows) {
				const last = groups[groups.length - 1];
				if (last && last.hash === row.hash) last.files.push({ path: row.path, item: row.item_id });
				else groups.push({ hash: row.hash, size: row.size, files: [{ path: row.path, item: row.item_id }] });
			}
			return groups;
		},
		fileCount: () => db.prepare('SELECT count(*) AS n FROM files').get().n,
		// A copy of the whole database, e.g. before Start over or a restore.
		backup(backupFile) {
			fs.mkdirSync(path.dirname(backupFile), { recursive: true, mode: 0o700 });
			db.prepare('VACUUM INTO ?').run(backupFile);
			fs.chmodSync(backupFile, 0o600);
		},
		// Settings → Start over: a copy of the database to backupFile, then every table emptied.
		reset(backupFile) {
			this.backup(backupFile);
			transaction(() => {
				for (const table of TABLES) db.exec(`DELETE FROM ${table}`);
			});
			db.exec('VACUUM');
		},
		// Settings → Start over → Restore: everything from a backup made by reset() takes the place of
		// what is in the database now (which the caller backs up first). Only the columns both have
		// are copied, so a backup from an older version works too.
		restore(backupFile) {
			db.prepare('ATTACH DATABASE ? AS old').run(backupFile);
			try {
				transaction(() => {
					for (const table of TABLES) {
						const cols = (schema) => db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().map((c) => c.name);
						const theirs = new Set(cols('old'));
						const shared = cols('main').filter((c) => theirs.has(c)).map((c) => `"${c}"`).join(', ');
						db.exec(`DELETE FROM main.${table}`);
						if (shared) db.exec(`INSERT INTO main.${table} (${shared}) SELECT ${shared} FROM old.${table}`);
					}
				});
			} finally {
				db.exec('DETACH DATABASE old');
			}
		},
		close: () => db.close()
	};
}

module.exports = { openDb, backupItems };
