'use strict';

// What the page may ask of the app: the Windows folder picker, opening a folder in Explorer,
// opening the release page, and the app's version. Nothing else from Electron reaches the page.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('photomaps', {
	pickFolder: (title, defaultPath) => ipcRenderer.invoke('pick-folder', { title, defaultPath }),
	showFolder: (dir) => ipcRenderer.invoke('show-folder', dir),
	openRelease: (url) => ipcRenderer.invoke('open-release', url),
	info: () => ipcRenderer.invoke('app-info')
});
