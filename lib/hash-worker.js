'use strict';

// Hashes files on a worker thread (BLAKE2b, 20 bytes), so several files are hashed at once and
// the server stays responsive. Messages in: { id, file }. Out: { id, hash } or { id, error },
// and { id, bytes } now and then for the progress bar.
//
// The 20-byte BLAKE2b is the same as photoSort's (Python: hashlib.blake2b(digest_size=20)), so
// their hashes can be compared. Node's own crypto only offers the 64-byte one; hash-wasm's
// WebAssembly version gives the 20-byte one about 40 times faster than plain JavaScript.

const fs = require('node:fs');
const { parentPort } = require('node:worker_threads');
const { createBLAKE2b } = require('./vendor/hash-wasm/blake2b.umd.min.js');

let hasher = null;   // one per worker; the main thread sends the next file only after an answer

parentPort.on('message', async ({ id, file }) => {
	try {
		hasher ||= await createBLAKE2b(160);
		hasher.init();
		let pending = 0;
		for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) {
			hasher.update(chunk);
			pending += chunk.length;
			if (pending >= 8 << 20) {
				parentPort.postMessage({ id, bytes: pending });
				pending = 0;
			}
		}
		if (pending) parentPort.postMessage({ id, bytes: pending });
		parentPort.postMessage({ id, hash: hasher.digest('hex') });
	} catch (err) {
		parentPort.postMessage({ id, error: err.message });
	}
});
