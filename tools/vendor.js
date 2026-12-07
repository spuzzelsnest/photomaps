'use strict';

// Copies the map libraries from node_modules into public/vendor/, so the app works without
// a CDN. Runs after npm install and before a build.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'vendor');
const FILES = {
	'leaflet/dist/leaflet.js': 'leaflet.js',
	'leaflet/dist/leaflet.css': 'leaflet.css',
	'leaflet/dist/images/marker-icon.png': 'images/marker-icon.png',
	'leaflet/dist/images/marker-icon-2x.png': 'images/marker-icon-2x.png',
	'leaflet/dist/images/marker-shadow.png': 'images/marker-shadow.png',
	'leaflet/dist/images/layers.png': 'images/layers.png',
	'leaflet/dist/images/layers-2x.png': 'images/layers-2x.png',
	'leaflet.markercluster/dist/leaflet.markercluster.js': 'leaflet.markercluster.js',
	'leaflet.markercluster/dist/MarkerCluster.css': 'MarkerCluster.css',
	'leaflet.heat/dist/leaflet-heat.js': 'leaflet-heat.js',
	'd3-array/dist/d3-array.min.js': 'd3-array.min.js',
	'd3-geo/dist/d3-geo.min.js': 'd3-geo.min.js',
	'topojson-client/dist/topojson-client.min.js': 'topojson-client.min.js',
	'world-atlas/land-110m.json': 'land-110m.json'
};

let missing = 0;
for (const [from, to] of Object.entries(FILES)) {
	const src = path.join(ROOT, 'node_modules', from);
	const dest = path.join(OUT, to);
	if (!fs.existsSync(src)) {
		console.warn(`vendor: missing ${from} (run npm install)`);
		missing++;
		continue;
	}
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(src, dest);
}
if (missing) process.exitCode = 1;
else console.log(`vendor: ${Object.keys(FILES).length} files in public/vendor`);
