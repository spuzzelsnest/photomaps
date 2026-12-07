'use strict';

// Hashes files on a worker thread (BLAKE2b, 20 bytes), so several files are hashed at once and
// the server stays responsive. Messages in: { id, file }. Out: { id, hash } or { id, error },
// and { id, bytes } now and then for the progress bar.

const fs = require('node:fs');
const { parentPort } = require('node:worker_threads');
const { Blake2b } = require('./blake2b');

parentPort.on('message', ({ id, file }) => {
	const hash = new Blake2b(20);
	let pending = 0;
	const stream = fs.createReadStream(file, { highWaterMark: 1 << 20 });
	stream.on('data', (chunk) => {
		hash.update(chunk);
		pending += chunk.length;
		if (pending >= 8 << 20) {
			parentPort.postMessage({ id, bytes: pending });
			pending = 0;
		}
	});
	stream.on('error', (err) => parentPort.postMessage({ id, error: err.message }));
	stream.on('end', () => {
		if (pending) parentPort.postMessage({ id, bytes: pending });
		parentPort.postMessage({ id, hash: hash.digest() });
	});
});
