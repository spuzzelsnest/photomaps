'use strict';

// Where photomaps keeps its own data. The Electron app sets PHOTOMAPS_DATA (next to the portable
// .exe, or in the user's app data folder); without it, data/ in the project folder is used.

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
	settings: path.join(DATA, 'settings.env')
};
