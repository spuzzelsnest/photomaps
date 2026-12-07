'use strict';

// exiftool (reads dates and places) and ffmpeg (makes pictures and playable videos).
//
// On Windows photomaps gets them itself: the first time, and again when there is a newer version,
// it downloads the official builds into tools/ in the data folder, checks each download against
// the checksum its maker publishes, and unpacks it with Windows' own tar.
//   exiftool  https://exiftool.org  (Windows 64-bit zip, from SourceForge)
//   ffmpeg    https://www.gyan.dev/ffmpeg/builds  (release "essentials" build)
// On a Mac or Linux they come from the system (Homebrew, apt, ...), as before.

const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const paths = require('./paths');

const run = promisify(execFile);

// PHOTOMAPS_TOOLS=win32 lets the download code be tried on another system (it will not run the tools).
const MANAGED = process.platform === 'win32' || process.env.PHOTOMAPS_TOOLS === 'win32';

const SOURCES = {
	exiftool: {
		label: 'exiftool',
		async latest(signal) {
			return (await text('https://exiftool.org/ver.txt', signal)).trim();
		},
		url: (v) => `https://sourceforge.net/projects/exiftool/files/exiftool-${v}_64.zip/download`,
		async sha256(v, signal) {
			const list = await text('https://exiftool.org/checksums.txt', signal);
			const line = list.split('\n').find((l) => l.startsWith(`SHA2-256(exiftool-${v}_64.zip)=`));
			return line ? line.split('=').pop().trim().toLowerCase() : null;
		},
		// The zip holds a folder with "exiftool(-k).exe" and exiftool_files/; the .exe is renamed
		// so it runs without waiting for a key press.
		async place(unpacked, dest) {
			const exe = await findFile(unpacked, (name) => /^exiftool.*\.exe$/i.test(name), 3);
			if (!exe) throw new Error('exiftool.exe is not in the download');
			await fsp.rename(path.dirname(exe), dest);
			await fsp.rename(path.join(dest, path.basename(exe)), path.join(dest, 'exiftool.exe'));
		}
	},
	ffmpeg: {
		label: 'ffmpeg',
		async latest(signal) {
			return (await text('https://www.gyan.dev/ffmpeg/builds/release-version', signal)).trim();
		},
		url: (v) => `https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-${v}-essentials_build.zip`,
		async sha256(v, signal) {
			const body = await text(`https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-${v}-essentials_build.zip.sha256`, signal);
			const hex = /\b[0-9a-f]{64}\b/i.exec(body);
			return hex ? hex[0].toLowerCase() : null;
		},
		// The zip holds ffmpeg-<v>-essentials_build/bin/ffmpeg.exe; that folder becomes tools/ffmpeg.
		async place(unpacked, dest) {
			const exe = await findFile(unpacked, (name) => name.toLowerCase() === 'ffmpeg.exe', 4);
			if (!exe) throw new Error('ffmpeg.exe is not in the download');
			await fsp.rename(path.dirname(path.dirname(exe)), dest);
		}
	}
};

async function text(url, signal) {
	const response = await fetch(url, { signal, headers: { 'User-Agent': 'photomaps' } });
	if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
	return response.text();
}

async function findFile(dir, test, depth) {
	const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const e of entries) if (e.isFile() && test(e.name)) return path.join(dir, e.name);
	if (depth > 0) {
		for (const e of entries) {
			if (!e.isDirectory()) continue;
			const found = await findFile(path.join(dir, e.name), test, depth - 1);
			if (found) return found;
		}
	}
	return null;
}

const toolDir = (name) => path.join(paths.tools, name);
const binDir = (name) => (name === 'ffmpeg' ? path.join(toolDir(name), 'bin') : toolDir(name));

// The downloaded tools go first on PATH, so the importer finds them by name.
function addToPath() {
	const dirs = Object.keys(SOURCES).map(binDir);
	const current = String(process.env.PATH || '').split(path.delimiter);
	process.env.PATH = [...dirs.filter((d) => !current.includes(d)), ...current].join(path.delimiter);
}

async function installedVersion(name) {
	return (await fsp.readFile(path.join(toolDir(name), 'photomaps-version.txt'), 'utf8').catch(() => '')).trim() || null;
}

// Version strings like 13.66 or 8.0.1, compared number by number.
function newer(a, b) {
	const pa = String(a).split(/[.-]/).map((n) => parseInt(n, 10) || 0);
	const pb = String(b).split(/[.-]/).map((n) => parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
	}
	return false;
}

// The version of a tool as it runs now (downloaded or from the system), or null.
async function runningVersion(name) {
	try {
		if (name === 'exiftool') return (await run('exiftool', ['-ver'], { timeout: 15000 })).stdout.trim();
		const out = (await run('ffmpeg', ['-version'], { timeout: 15000 })).stdout;
		return (/ffmpeg version (\S+)/.exec(out) || [])[1] || 'found';
	} catch {
		return null;
	}
}

// What is installed and what is newest, for the settings screen.
async function status({ online = true, signal } = {}) {
	const out = { managed: MANAGED };
	for (const name of Object.keys(SOURCES)) {
		const entry = { installed: MANAGED ? await installedVersion(name) : null, running: MANAGED && process.platform !== 'win32' ? null : await runningVersion(name) };
		if (MANAGED && online) {
			try {
				entry.latest = await SOURCES[name].latest(signal);
				entry.update = !entry.installed || newer(entry.latest, entry.installed);
			} catch (err) {
				entry.error = err.message;
			}
		}
		out[name] = entry;
	}
	return out;
}

// Downloads to a file, hashing on the way; job.done/total follow the bytes.
async function download(url, file, job, signal) {
	const response = await fetch(url, { signal, redirect: 'follow', headers: { 'User-Agent': 'photomaps' } });
	if (!response.ok || !response.body) throw new Error(`download failed: ${response.status}`);
	job.total = Number(response.headers.get('content-length')) || 0;
	job.done = 0;
	const hash = createHash('sha256');
	const out = fs.createWriteStream(file);
	try {
		for await (const chunk of response.body) {
			hash.update(chunk);
			job.done += chunk.length;
			if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
		}
	} finally {
		await new Promise((resolve) => out.end(resolve));
	}
	return hash.digest('hex');
}

async function install(name, version, job, signal) {
	const source = SOURCES[name];
	const work = path.join(paths.tools, `.${name}-${process.pid}`);
	await fsp.rm(work, { recursive: true, force: true });
	await fsp.mkdir(work, { recursive: true });
	try {
		job.detail = `${source.label} ${version}`;
		const expected = await source.sha256(version, signal);
		if (!expected) throw new Error(`no checksum published for ${source.label} ${version}`);
		const zip = path.join(work, 'download.zip');
		const got = await download(source.url(version), zip, job, signal);
		if (got !== expected) throw new Error(`the ${source.label} download does not match its checksum`);
		const unpacked = path.join(work, 'unpacked');
		await fsp.mkdir(unpacked);
		// Windows 10 and 11 have tar (bsdtar), which reads zip files.
		const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
		await run(tar, ['-xf', zip, '-C', unpacked], { signal, maxBuffer: 1 << 24 });
		const next = path.join(work, 'ready');
		await source.place(unpacked, next);
		await fsp.writeFile(path.join(next, 'photomaps-version.txt'), `${version}\n`);
		// Swap the new version in; the old one is removed only after that worked.
		const old = path.join(work, 'old');
		await fsp.rename(toolDir(name), old).catch((err) => { if (err.code !== 'ENOENT') throw err; });
		await fsp.rename(next, toolDir(name));
	} finally {
		await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
	}
}

// Makes sure exiftool and ffmpeg are there (Windows). update: also replace older versions.
// Returns the names of the tools that were installed or updated.
async function ensure(job, signal, { update = false } = {}) {
	if (!MANAGED) return [];
	await fsp.mkdir(paths.tools, { recursive: true });
	const changed = [];
	for (const name of Object.keys(SOURCES)) {
		const have = await installedVersion(name);
		// A tool that is already on this computer (e.g. ffmpeg installed with winget) is used as it is.
		const system = have ? null : await runningVersion(name);
		if ((have || system) && !update) continue;
		try {
			const latest = await SOURCES[name].latest(signal);
			if (have && !newer(latest, have)) continue;
			job.log(`${have ? 'Updating' : 'Downloading'} ${name} ${latest}${have ? ` (was ${have})` : ''}`);
			await install(name, latest, job, signal);
			changed.push(`${name} ${latest}`);
		} catch (err) {
			if (signal?.aborted) throw err;
			// A download site that is down should not stop the import when a working tool is there.
			if (have || system) {
				job.log(`Could not get a new ${name} (${err.message}); using the ${name} that is already there.`);
				continue;
			}
			throw new Error(`photomaps needs ${name} and could not download it (${err.message}). Is the internet connected? Try again later, or install ${name} yourself.`);
		}
	}
	job.detail = '';
	return changed;
}

module.exports = { addToPath, status, ensure, newer, MANAGED, SOURCES };
