'use strict';

// Where photomaps keeps its own data. The Electron app (Windows) sets PHOTOMAPS_DATA (next to the
// portable .exe, or in the user's app data folder), and keeps its settings in settings.env there.
// Without it (the server on a Mac or Linux), data/ in the project folder is used, and the settings
// are in .env next to package.json.

const path = require('node:path');

const BASE = path.join(__dirname, '..');
const DATA = path.resolve(process.env.PHOTOMAPS_DATA || path.join(BASE, 'data'));

module.exports = {
	BASE,
	DATA,
	db: path.join(DATA, 'photomap.db'),
	media: path.join(DATA, 'media', 'photos'),
	cities: path.join(DATA, 'cities15000.txt'),
	lock: path.join(DATA, 'import.lock'),
	tools: path.join(DATA, 'tools'),
	settings: process.env.PHOTOMAPS_DATA ? path.join(DATA, 'settings.env') : path.join(BASE, '.env')
};
