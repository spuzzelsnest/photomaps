'use strict';

// The photomaps server: the page, the API and the web copies of the photos, on this computer
// only (127.0.0.1). The Electron app starts it on a free port and opens a window on it.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const paths = require('./paths');

function startServer({ port = 0, host = '127.0.0.1' } = {}) {
	fs.mkdirSync(paths.DATA, { recursive: true, mode: 0o700 });
	require('./env').loadEnv();
	require('./tools').addToPath();
	const { createHandler } = require('./static-server');
	const { openDb } = require('./db');
	const { createImporter } = require('./importer');
	const { createApi } = require('./api');

	const store = openDb(paths.db);
	const importer = createImporter(store, paths);
	const handler = createHandler(path.join(paths.BASE, 'public'), {
		api: createApi({ store, importer, paths }),
		mounts: { '/media/photos/': paths.media }
	});
	const server = http.createServer(handler);

	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, host, () => {
			const { port: actual } = server.address();
			console.log(`photomaps: http://${host}:${actual}/  (${store.itemCount()} photos and videos, data in ${paths.DATA})`);
			resolve({
				port: actual,
				url: `http://${host}:${actual}/`,
				close() {
					importer.stop();
					server.close();
					store.close();
				}
			});
		});
	});
}

module.exports = { startServer };
