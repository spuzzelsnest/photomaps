'use strict';

// Request handler for the photomaps server: read-only static files (GET/HEAD) from the web
// folder, plus the JSON API under /api/.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MIME = {
	html: 'text/html; charset=utf-8',
	htm: 'text/html; charset=utf-8',
	txt: 'text/plain; charset=utf-8',
	css: 'text/css; charset=utf-8',
	js: 'text/javascript; charset=utf-8',
	mjs: 'text/javascript; charset=utf-8',
	json: 'application/json; charset=utf-8',
	geojson: 'application/geo+json; charset=utf-8',
	map: 'application/json; charset=utf-8',
	xml: 'application/xml; charset=utf-8',
	svg: 'image/svg+xml',
	gif: 'image/gif',
	bmp: 'image/bmp',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	png: 'image/png',
	webp: 'image/webp',
	avif: 'image/avif',
	ico: 'image/x-icon',
	woff: 'font/woff',
	woff2: 'font/woff2',
	mp4: 'video/mp4',
	webm: 'video/webm',
	mp3: 'audio/mpeg',
	pdf: 'application/pdf'
};

const SECURITY_HEADERS = {
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'SAMEORIGIN',
	'Referrer-Policy': 'no-referrer',
	'Cross-Origin-Opener-Policy': 'same-origin'
};

function log(req, status) {
	const ip = req.socket.remoteAddress;
	console.log(`${new Date().toISOString()} ${ip} ${req.method} ${req.url} ${status}`);
}

function sendText(req, res, status, message, extraHeaders = {}) {
	res.writeHead(status, {
		...SECURITY_HEADERS,
		'Content-Type': 'text/plain; charset=utf-8',
		'Content-Length': Buffer.byteLength(message),
		...extraHeaders
	});
	res.end(req.method === 'HEAD' ? undefined : message);
	log(req, status);
}

// Resolve the request URL to a real file inside root, or return null.
async function resolveFile(realRoot, rawUrl) {
	let pathname;
	try {
		pathname = decodeURIComponent(new URL(rawUrl, 'http://localhost').pathname);
	} catch {
		return { status: 400 };
	}
	if (pathname.includes('\0')) return { status: 400 };

	// Never serve hidden files or folders (.git, .env, .DS_Store, ...).
	if (pathname.split('/').some((part) => part.startsWith('.'))) return { status: 404 };

	let candidate = path.join(realRoot, pathname);
	if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) return { status: 403 };

	try {
		let stat = await fsp.stat(candidate);
		if (stat.isDirectory()) {
			candidate = path.join(candidate, 'index.html');
			stat = await fsp.stat(candidate);
		}
		if (!stat.isFile()) return { status: 404 };

		// Follow symlinks and make sure the target is still inside root.
		const real = await fsp.realpath(candidate);
		if (!real.startsWith(realRoot + path.sep)) return { status: 403 };
		return { status: 200, file: real, size: stat.size };
	} catch {
		return { status: 404 };
	}
}

// options.api: optional async (req, res) => boolean; it handles /api/ requests and returns true
// when it answered. Everything else stays read-only static files.
// options.mounts: { '/media/': '/some/folder' } serves a URL prefix from another folder.
function createHandler(root, options = {}) {
	const realDir = (dir) => {
		if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
		return fs.realpathSync(dir);
	};
	const realRoot = realDir(root);
	const mounts = Object.entries(options.mounts || {}).map(([prefix, dir]) => [prefix, realDir(dir)]);

	return async function handler(req, res) {
		if (options.api && req.url.startsWith('/api/')) {
			try {
				if (await options.api(req, res)) {
					log(req, res.statusCode);
					return;
				}
			} catch (err) {
				console.error(`API error: ${err.message}`);
				if (!res.headersSent) return sendText(req, res, 500, 'Internal Server Error');
				return res.destroy();
			}
			return sendText(req, res, 404, 'Not Found');
		}
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			return sendText(req, res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
		}

		const mount = mounts.find(([prefix]) => req.url.startsWith(prefix));
		const result = mount
			? await resolveFile(mount[1], req.url.slice(mount[0].length - 1))
			: await resolveFile(realRoot, req.url);
		if (result.status === 400) return sendText(req, res, 400, 'Bad Request');
		if (result.status === 403) return sendText(req, res, 403, 'Forbidden');
		if (result.status !== 200) return sendText(req, res, 404, 'Not Found');

		const ext = path.extname(result.file).slice(1).toLowerCase();
		const headers = {
			...SECURITY_HEADERS,
			'Content-Type': MIME[ext] || 'application/octet-stream',
			'Accept-Ranges': 'bytes',
			'Cache-Control': 'no-cache'
		};

		// Byte ranges, so video can play in Safari and seek everywhere. One range only;
		// anything else gets the whole file.
		let start = 0;
		let end = result.size - 1;
		let status = 200;
		const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
		if (range && (range[1] || range[2])) {
			if (range[1]) {
				start = Number(range[1]);
				if (range[2]) end = Math.min(Number(range[2]), result.size - 1);
			} else {
				start = Math.max(0, result.size - Number(range[2]));
			}
			if (start > end || start >= result.size) {
				return sendText(req, res, 416, 'Range Not Satisfiable', { 'Content-Range': `bytes */${result.size}` });
			}
			status = 206;
			headers['Content-Range'] = `bytes ${start}-${end}/${result.size}`;
		}
		headers['Content-Length'] = end - start + 1;
		res.writeHead(status, headers);
		log(req, status);
		if (req.method === 'HEAD') return res.end();

		const stream = fs.createReadStream(result.file, { start, end });
		stream.on('error', (err) => {
			console.error(`Read error on ${result.file}: ${err.message}`);
			res.destroy();
		});
		stream.pipe(res);
	};
}

// Port: PORT env, then the default. Host: HOST env, default 127.0.0.1 (this computer only).
// Use HOST=0.0.0.0 to share on the LAN.
function listenOptions(defaultPort) {
	const port = Number(process.env.PORT || defaultPort);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`Invalid port: ${process.env.PORT}`);
	}
	return { port, host: process.env.HOST || '127.0.0.1' };
}

module.exports = { createHandler, listenOptions, SECURITY_HEADERS };
