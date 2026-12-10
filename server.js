#!/usr/bin/env node
'use strict';

// photomaps: one server for the page, the API and the web copies of your photos.
//
//   node server.js        (or: npm start)
//
// Settings come from .env (see .env.example), or from the settings screen in the app.
// HTTPS when there is a certificate in cert/ (npm run cert), otherwise plain HTTP, which is
// fine as long as the app stays on this computer (HOST=127.0.0.1, the default).

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
require('./lib/env').loadEnv();
const { createHandler, listenOptions } = require('./lib/static-server');
const { openDb } = require('./lib/db');
const { createImporter } = require('./lib/importer');
const { createApi } = require('./lib/api');

const paths = require('./lib/paths');
const { BASE, DATA } = paths;

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const store = openDb(paths.db);
const importer = createImporter(store, paths);

const { port, host } = listenOptions(8450);
process.env.LISTEN_HOST = host;
process.env.LISTEN_PORT = String(port);

const handler = createHandler(path.join(BASE, 'public'), {
	api: createApi({ store, importer, paths }),
	mounts: { '/media/photos/': paths.media }
});

let server;
let scheme = 'http';
const certDir = path.join(BASE, 'cert');
if (fs.existsSync(path.join(certDir, 'https.key')) && fs.existsSync(path.join(certDir, 'https.crt'))) {
	server = https.createServer({
		key: fs.readFileSync(path.join(certDir, 'https.key')),
		cert: fs.readFileSync(path.join(certDir, 'https.crt')),
		// Only needed when the key was created with a passphrase.
		passphrase: process.env.HTTPS_KEY_PASSPHRASE || undefined,
		minVersion: 'TLSv1.2'
	}, handler);
	scheme = 'https';
} else {
	server = http.createServer(handler);
	if (host !== '127.0.0.1' && host !== 'localhost') {
		console.warn('Warning: shared on the network without HTTPS. Run npm run cert to make a certificate.');
	}
}

server.on('error', (err) => {
	if (err.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. Set another PORT in .env, e.g. PORT=8451`);
	else console.error(err.message);
	process.exit(1);
});
server.listen(port, host, () => {
	const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
	console.log(`photomaps: ${scheme}://${shown}:${port}/  (${store.itemCount()} photos and videos)`);
	if (!process.env.PHOTOS_DIR && !process.env.VIDEOS_DIR) console.log('No folders chosen yet: open the page and pick them in Settings.');
});

function shutdown() {
	server.close();
	store.close();
	process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
