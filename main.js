'use strict';

// photomaps, the Electron app: starts the server on this computer and opens a window on it.
//
// Data (database, picture copies, tools, settings) lives next to the portable .exe in
// photomaps-data\, so the whole app can sit on a USB stick or in any folder. When it is not the
// portable .exe (npm start), data goes to the user's app data folder.

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const REPO_URL = 'https://github.com/spuzzelsnest/photomaps';

const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const dataDir = process.env.PHOTOMAPS_DATA || (portableDir
	? path.join(portableDir, 'photomaps-data')
	: path.join(app.getPath('userData'), 'data'));
process.env.PHOTOMAPS_DATA = dataDir;
process.env.PHOTOMAPS_VERSION = app.getVersion();
// Windows' Pictures and Videos folders, but not when OneDrive has taken them over: then every copy
// would be uploaded. Then the Pictures and Videos folders in the user's own folder are used.
const oneDriveRoots = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']
	.map((name) => process.env[name]).filter(Boolean).map((dir) => path.resolve(dir));
const inOneDrive = (dir) => oneDriveRoots.some((root) => {
	const a = path.resolve(dir).toLowerCase();
	const b = root.toLowerCase();
	return a === b || a.startsWith(b + path.sep);
});
process.env.PHOTOMAPS_ONEDRIVE = oneDriveRoots.join(path.delimiter);
for (const [key, name, folder] of [['PHOTOMAPS_PICTURES', 'pictures', 'Pictures'], ['PHOTOMAPS_VIDEOS', 'videos', 'Videos']]) {
	try {
		const known = app.getPath(name);
		process.env[key] = inOneDrive(known) ? path.join(app.getPath('home'), folder) : known;
	} catch { /* not known on this system */ }
}
// Portable: keep Chromium's own files (cache, local storage) next to the data too.
if (portableDir) app.setPath('userData', path.join(dataDir, 'app'));

// The folder itself, or the nearest folder above it that exists (a destination that is not made yet),
// so the picker opens there and not in whatever folder Windows remembers.
function nearestFolder(dir) {
	if (!dir) return undefined;
	let at = path.resolve(String(dir));
	for (;;) {
		try { if (fs.statSync(at).isDirectory()) return at; } catch { /* not there */ }
		const up = path.dirname(at);
		if (up === at) return undefined;
		at = up;
	}
}

// A log file in the data folder, for when something needs looking into (kept under 2 MB).
function setUpLog() {
	try {
		fs.mkdirSync(dataDir, { recursive: true });
		const file = path.join(dataDir, 'photomaps.log');
		if (fs.existsSync(file) && fs.statSync(file).size > 2e6) fs.renameSync(file, `${file}.old`);
		const stream = fs.createWriteStream(file, { flags: 'a' });
		for (const level of ['log', 'warn', 'error']) {
			const original = console[level].bind(console);
			console[level] = (...args) => {
				original(...args);
				stream.write(`${new Date().toISOString()} ${level} ${args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')}\n`);
			};
		}
	} catch {
		// no log file: the app works without it
	}
}

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	setUpLog();
	let win = null;
	let server = null;

	app.on('second-instance', () => {
		if (!win) return;
		if (win.isMinimized()) win.restore();
		win.focus();
	});

	ipcMain.handle('pick-folder', async (event, { title, defaultPath } = {}) => {
		const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
			title: String(title || 'Choose a folder'),
			defaultPath: nearestFolder(defaultPath),
			properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']
		});
		return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
	});

	// Opens a folder of hers in Explorer (only folders, never files or programs).
	ipcMain.handle('show-folder', async (event, dir) => {
		const target = String(dir || '');
		if (!path.isAbsolute(target) || !fs.existsSync(target) || !fs.statSync(target).isDirectory()) return false;
		return (await shell.openPath(target)) === '';
	});

	// Only the project's own GitHub pages open in the browser.
	ipcMain.handle('open-release', async (event, url) => {
		const target = String(url || '');
		if (target !== REPO_URL && !target.startsWith(`${REPO_URL}/`)) return false;
		await shell.openExternal(target);
		return true;
	});

	ipcMain.handle('app-info', () => ({ version: app.getVersion(), portable: !!portableDir, data: dataDir }));

	async function createWindow() {
		const { startServer } = require('./lib/server');
		server = await startServer({ port: 0 });
		win = new BrowserWindow({
			width: 1400,
			height: 900,
			minWidth: 720,
			minHeight: 500,
			title: 'photomaps',
			backgroundColor: '#0b0d12',
			autoHideMenuBar: true,
			show: false,
			webPreferences: {
				preload: path.join(__dirname, 'preload.js'),
				contextIsolation: true,
				sandbox: true,
				nodeIntegration: false,
				spellcheck: false
			}
		});
		win.once('ready-to-show', () => win.show());
		// The window only ever shows the local server; links elsewhere open nowhere.
		const local = (url) => url.startsWith(server.url);
		win.webContents.on('will-navigate', (event, url) => { if (!local(url)) event.preventDefault(); });
		win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
		win.on('closed', () => { win = null; });
		await win.loadURL(server.url);
	}

	app.whenReady().then(async () => {
		if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
		try {
			await createWindow();
		} catch (err) {
			console.error(err);
			dialog.showErrorBox('photomaps could not start', String(err && err.message || err));
			app.quit();
		}
	});

	app.on('window-all-closed', () => app.quit());
	app.on('will-quit', () => {
		if (server) server.close();
	});
}
