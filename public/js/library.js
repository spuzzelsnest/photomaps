'use strict';

// Settings screen, "Import a disk", folder picker, updates and loading screen of photomaps.
// Talks to /api/settings, /api/copy, /api/updates and /api/import; everything is built as DOM
// nodes with text, never as HTML. photomap.js calls window.photoLibrary.
// In the app, window.photomaps (preload.js) gives the Windows folder picker.

(function () {
	const numFmt = new Intl.NumberFormat('en-GB');
	const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

	function el(tag, props = {}, children = []) {
		const node = document.createElement(tag);
		for (const [key, value] of Object.entries(props)) {
			if (key === 'dataset') Object.assign(node.dataset, value);
			else if (key === 'on') for (const [ev, fn] of Object.entries(value)) node.addEventListener(ev, fn);
			else node[key] = value;
		}
		node.append(...[].concat(children).filter((c) => c !== null && c !== undefined && c !== false));
		return node;
	}

	async function api(url, options = {}) {
		const response = await fetch(url, {
			cache: 'no-store',
			...options,
			headers: options.body ? { 'Content-Type': 'application/json' } : undefined
		});
		let data = null;
		try {
			data = await response.json();
		} catch {
			data = null;
		}
		if (!response.ok) {
			throw Object.assign(new Error((data && data.error) || `The server answered ${response.status}`), { status: response.status });
		}
		return data;
	}

	const post = (url, body = {}) => api(url, { method: 'POST', body: JSON.stringify(body) });

	function bytes(n) {
		const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
		let i = 0;
		let v = Number(n) || 0;
		while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
		return `${v.toLocaleString('en-GB', { maximumFractionDigits: v < 10 && i ? 1 : 0 })} ${units[i]}`;
	}

	function clock(seconds) {
		const s = Math.max(0, Math.round(seconds || 0));
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		const pad = (n) => String(n).padStart(2, '0');
		return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
	}

	// Keyboard focus stays inside an open dialog; Escape closes it.
	function trapFocus(root, onEscape) {
		// Move the focus into the dialog once it is on the page, so Escape and Tab work straight away.
		root.tabIndex = -1;
		requestAnimationFrame(() => { if (root.isConnected && !root.contains(document.activeElement)) root.focus(); });
		root.addEventListener('keydown', (e) => {
			e.stopPropagation();
			if (e.key === 'Escape' && onEscape) { e.preventDefault(); onEscape(); return; }
			if (e.key !== 'Tab') return;
			const focusable = [...root.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')]
				.filter((n) => !n.disabled && n.offsetParent !== null);
			if (!focusable.length) return;
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
			else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
		});
	}

	// ---------- folder picker ----------

	const native = window.photomaps;

	function pickFolder(startPath, title) {
		if (native) return native.pickFolder(title, startPath || undefined);
		return new Promise((resolve) => {
			const list = el('div', { className: 'fp-list', role: 'listbox', ariaLabel: 'Folders' });
			const crumbs = el('div', { className: 'fp-crumbs' });
			const shortcuts = el('div', { className: 'fp-shortcuts' });
			const counts = el('span', { className: 'muted fp-counts' });
			const error = el('p', { className: 'form-error', hidden: true });
			const choose = el('button', { type: 'button', className: 'btn primary', textContent: 'Choose this folder', disabled: true });
			const typed = el('input', { type: 'text', className: 'fp-path', placeholder: 'Full path, e.g. ~/Pictures', ariaLabel: 'Folder path', spellcheck: false });
			let current = null;

			const close = (value) => {
				overlay.remove();
				resolve(value);
			};
			const overlay = el('div', { className: 'modal-back fp', role: 'dialog', ariaModal: 'true', ariaLabel: title }, [
				el('div', { className: 'modal glass-card' }, [
					el('header', { className: 'modal-head' }, [
						el('h2', { textContent: title }),
						el('button', { type: 'button', className: 'icon-btn', ariaLabel: 'Close', textContent: '×', on: { click: () => close(null) } })
					]),
					shortcuts,
					el('form', { className: 'fp-go', on: { submit: (e) => { e.preventDefault(); if (typed.value.trim()) open(typed.value.trim()); } } }, [
						typed,
						el('button', { type: 'submit', className: 'btn', textContent: 'Go' })
					]),
					crumbs,
					list,
					error,
					el('footer', { className: 'modal-foot' }, [
						counts,
						el('span', { className: 'spacer' }),
						el('button', { type: 'button', className: 'btn', textContent: 'Cancel', on: { click: () => close(null) } }),
						choose
					])
				])
			]);
			choose.addEventListener('click', () => current && close(current.path));
			trapFocus(overlay, () => close(null));
			document.body.append(overlay);

			function showShortcuts(items) {
				shortcuts.replaceChildren(...(items || []).map((s) =>
					el('button', { type: 'button', className: `chip${s.drive ? ' drive' : ''}`, textContent: s.name, title: s.path, on: { click: () => open(s.path) } })));
			}

			async function open(dir) {
				error.hidden = true;
				list.classList.add('busy');
				try {
					const data = await api(`/api/folders?path=${encodeURIComponent(dir)}`);
					current = data;
					typed.value = data.path;
					showShortcuts(data.shortcuts);
					// Breadcrumbs: each folder on the way is a button.
					crumbs.replaceChildren(...(data.crumbs || []).flatMap((crumb, i) => [
						i > 0 ? el('span', { className: 'crumb-sep', textContent: '›', ariaHidden: 'true' }) : null,
						el('button', { type: 'button', className: 'crumb', textContent: crumb.name, on: { click: () => open(crumb.path) } })
					].filter(Boolean)));
					const rows = [];
					if (data.parent) {
						rows.push(el('button', { type: 'button', className: 'fp-row up', role: 'option', on: { click: () => open(data.parent) } }, [
							el('span', { className: 'fp-icon', textContent: '↑', ariaHidden: 'true' }), el('span', { textContent: 'Up one folder' })
						]));
					}
					for (const folder of data.folders) {
						rows.push(el('button', { type: 'button', className: 'fp-row', role: 'option', on: { click: () => open(folder.path) } }, [
							el('span', { className: 'fp-icon folder', ariaHidden: 'true' }), el('span', { textContent: folder.name })
						]));
					}
					if (!data.folders.length) rows.push(el('p', { className: 'muted fp-none', textContent: 'No folders inside this one.' }));
					list.replaceChildren(...rows);
					list.scrollTop = 0;
					const bits = [];
					if (data.photos) bits.push(`${numFmt.format(data.photos)} photo${data.photos === 1 ? '' : 's'}`);
					if (data.videos) bits.push(`${numFmt.format(data.videos)} video${data.videos === 1 ? '' : 's'}`);
					counts.textContent = bits.length ? `${bits.join(', ')} here, plus what is in the folders inside` : 'Folders inside are included too';
					choose.disabled = false;
				} catch (err) {
					error.textContent = err.message;
					error.hidden = false;
				} finally {
					list.classList.remove('busy');
				}
			}

			if (startPath) open(startPath);
			else {
				api('/api/folders').then((data) => {
					showShortcuts(data.shortcuts);
					const pictures = data.shortcuts.find((s) => s.name === 'Pictures') || data.shortcuts[0];
					if (pictures) open(pictures.path);
				}).catch((err) => { error.textContent = err.message; error.hidden = false; });
			}
			setTimeout(() => typed.focus(), 30);
		});
	}

	// ---------- settings ----------

	let settingsOpen = false;

	async function openSettings({ welcome = false } = {}) {
		if (settingsOpen) return;
		settingsOpen = true;
		const card = el('div', { className: 'modal glass-card settings' }, el('p', { className: 'muted', textContent: 'Loading settings…' }));
		const overlay = el('div', { className: 'modal-back', role: 'dialog', ariaModal: 'true', ariaLabel: 'Settings' }, card);
		const close = () => {
			overlay.remove();
			settingsOpen = false;
		};
		trapFocus(overlay, welcome ? null : close);
		document.body.append(overlay);

		let data;
		try {
			data = await api('/api/settings');
		} catch (err) {
			card.replaceChildren(
				el('header', { className: 'modal-head' }, [
					el('h2', { textContent: 'Settings' }),
					el('button', { type: 'button', className: 'icon-btn', ariaLabel: 'Close', textContent: '×', on: { click: close } })
				]),
				el('p', { textContent: err.status === 403 ? 'Settings can only be changed on the computer that runs photomaps. Open it there, at localhost.' : err.message })
			);
			return;
		}

		const folders = { photos: [...data.photosDirs], videos: [...data.videosDirs], trips: [...(data.tripFolders || [])] };
		const error = el('p', { className: 'form-error', role: 'alert', hidden: true });

		function folderList(kind, label, hint) {
			const box = el('div', { className: 'folder-list' });
			const draw = () => {
				box.replaceChildren(...[
					...folders[kind].map((dir, i) => el('div', { className: 'folder-row' }, [
						el('span', { className: 'fp-icon folder', ariaHidden: 'true' }),
						el('span', { className: 'folder-path', title: dir }, [
							el('b', { textContent: dir.split(/[\\/]/).filter(Boolean).pop() || dir }),
							el('small', { className: 'muted', textContent: dir })
						]),
						el('button', {
							type: 'button', className: 'icon-btn small', textContent: '×', ariaLabel: `Remove ${dir}`, title: 'Remove',
							on: { click: () => { folders[kind].splice(i, 1); draw(); } }
						})
					])),
					folders[kind].length ? null : el('p', { className: 'muted folder-none', textContent: kind === 'trips' ? 'None: only #trip folders inside the photo and video folders count.' : 'No folder yet.' }),
					el('button', {
						type: 'button', className: 'btn add', textContent: '+ Add a folder',
						on: {
							click: async () => {
								const title = kind === 'trips' ? 'Choose a disk or folder with #trip folders' : `Choose a ${kind === 'photos' ? 'photo' : 'video'} folder`;
								const dir = await pickFolder(folders[kind][folders[kind].length - 1], title);
								if (dir && !folders[kind].includes(dir)) folders[kind].push(dir);
								draw();
							}
						}
					})
				].filter(Boolean));
			};
			draw();
			return el('section', { className: 'set-section' }, [el('h3', { textContent: label }), el('p', { className: 'muted hint', textContent: hint }), box]);
		}

		const videoCopies = el('input', { type: 'checkbox', checked: data.videoCopies, id: 'setVideoCopies' });
		const sortMedia = el('input', { type: 'checkbox', checked: data.sortMedia, id: 'setSortMedia' });
		// Sharing on the home network: only for the server (node server.js), not in the Windows app.
		const server = data.kind === 'server';
		const share = el('input', { type: 'checkbox', checked: data.host === '0.0.0.0', id: 'setShare' });
		const port = el('input', { type: 'number', min: 1024, max: 65535, value: data.port, id: 'setPort', className: 'port' });
		const restartNote = el('p', { className: 'muted hint', hidden: true, textContent: 'Restart photomaps to use the new sharing settings (see the README).' });
		const showRestart = () => { restartNote.hidden = share.checked === (data.listening.host === '0.0.0.0') && Number(port.value) === data.listening.port; };
		share.addEventListener('change', showRestart);
		port.addEventListener('input', showRestart);

		const save = el('button', { type: 'button', className: 'btn primary', textContent: 'Save and load photos' });
		const reload = el('button', { type: 'button', className: 'btn', textContent: 'Look for new photos', title: 'Load the folders again without changing them' });

		async function submit(body) {
			error.hidden = true;
			save.disabled = reload.disabled = true;
			try {
				const result = await api('/api/settings', { method: 'PUT', body: JSON.stringify(body) });
				close();
				if (result.import && result.import.state === 'running') showLoading();
			} catch (err) {
				error.textContent = err.message;
				error.hidden = false;
			} finally {
				save.disabled = reload.disabled = false;
			}
		}
		const values = () => ({
			photosDirs: folders.photos,
			videosDirs: folders.videos,
			tripFolders: folders.trips,
			videoCopies: videoCopies.checked,
			sortMedia: sortMedia.checked,
			...(server ? { shareOnNetwork: share.checked, port: Number(port.value) } : {})
		});
		save.addEventListener('click', () => {
			if (!folders.photos.length && !folders.videos.length) {
				error.textContent = 'Add at least one folder with photos or videos.';
				error.hidden = false;
				return;
			}
			submit(values());
		});
		reload.addEventListener('click', () => submit(values()));

		const library = data.items || data.unplaced
			? `${numFmt.format(data.items || 0)} photos and videos on the map${data.unplaced ? `, ${numFmt.format(data.unplaced)} without a location` : ''}${data.generated ? `, last loaded ${dateFmt.format(new Date(data.generated))}` : ''}.`
			: 'Nothing on the map yet.';

		card.replaceChildren(
			el('header', { className: 'modal-head' }, [
				el('div', {}, [
					el('h2', { textContent: welcome ? 'Welcome to photomaps' : 'Settings' }),
					el('p', { className: 'muted', textContent: welcome
						? 'Choose the folders with your photos and videos. Every photo with a location is put on the map. Your files are only read, never changed.'
						: library })
				]),
				welcome ? null : el('button', { type: 'button', className: 'icon-btn', ariaLabel: 'Close', textContent: '×', on: { click: close } })
			]),
			el('div', { className: 'modal-body' }, [
				welcome ? null : el('section', { className: 'set-section' }, [
					el('h3', { textContent: 'From a disk' }),
					el('p', { className: 'muted hint', textContent: 'Photos and videos on a disk, USB stick or memory card are copied to your photo and video folders first, by year and month if you like, then put on the map.' }),
					el('button', { type: 'button', className: 'btn', textContent: '＋ Import a disk…', on: { click: () => { close(); openImport(); } } })
				]),
				folderList('photos', 'Photo folders', 'Folders inside them are included too.'),
				folderList('videos', 'Video folders', 'Videos with a location show on the map as well.'),
				folderList('trips', 'Trips from folder names', 'A folder with #trip in its name is a trip: "Munchen #trip", or "Verlof Engeland #trip=Canterbury" to name the place. Its photos without GPS get a pin there, with a dashed ring; nothing is written into the files. When your photos were copied by year and month, add the disk they came from (like your NAS): photomaps finds the copies by name, size and date.'),
				el('section', { className: 'set-section' }, [
					el('h3', { textContent: 'Videos' }),
					el('label', { className: 'switch', htmlFor: 'setVideoCopies' }, [
						videoCopies,
						el('span', {}, [el('b', { textContent: 'Make videos playable' }),
							el('span', { className: 'muted', textContent: 'Makes a copy that plays everywhere. Slow the first time.' })])
					]),
					el('label', { className: 'switch', htmlFor: 'setSortMedia' }, [
						sortMedia,
						el('span', {}, [el('b', { textContent: 'Move videos and photos to their own folder' }),
							el('span', { className: 'muted', textContent: 'A video in a photo folder goes to the same subfolder of the video folder (Photos/2026/Munich → Videos/2026/Munich), and the other way round. Nothing is overwritten; Live Photos stay together. The first photo folder goes with the first video folder.' })])
					])
				]),
				server && !welcome ? el('section', { className: 'set-section' }, [
					el('h3', { textContent: 'Sharing' }),
					el('label', { className: 'switch', htmlFor: 'setShare' }, [
						share,
						el('span', {}, [el('b', { textContent: 'Share on my home network' }),
							el('span', { className: 'muted', textContent: 'Lets phones and other computers at home open the map. There is no password, so only on a network you trust.' })])
					]),
					el('label', { className: 'inline', htmlFor: 'setPort' }, [el('span', { textContent: 'Port' }), port]),
					restartNote
				]) : null,
				welcome ? null : duplicatesSection(data.duplicates, close),
				// Right after a Start over the welcome screen shows, so the undo is offered there too.
				welcome && !(data.startOver && data.startOver.last) ? null : startOverSection(data, close),
				updatesSection(data, close),
				error
			]),
			el('footer', { className: 'modal-foot' }, [
				welcome || !(data.items || data.unplaced) ? null : reload,
				el('span', { className: 'spacer' }),
				welcome ? null : el('button', { type: 'button', className: 'btn', textContent: 'Cancel', on: { click: close } }),
				save
			])
		);
		save.focus();
	}

	// Duplicates: the photo and video folders checked by content. The extra copies are only moved
	// (to a _photomaps-duplicates folder) after the list was shown and the move was confirmed.
	const RECHECK = 'photomaps-check-duplicates';
	const LAST_DISK = 'photomaps-last-disk-folder';
	function duplicatesSection(count, closeSettings) {
		const body = el('div', { className: 'dup-body' });
		const check = el('button', { type: 'button', className: 'btn', textContent: 'Check for duplicates' });
		const intro = el('p', { className: 'muted hint', textContent: (count
			? `${numFmt.format(count)} file${count === 1 ? ' is an exact copy' : 's are exact copies'} of another file (the same content hash, also under another name). `
			: 'No exact copies were found by the last import (files are compared by their content hash). ') +
			'If the folders changed since then, the photos are loaded first. Nothing is changed until you confirm.' });

		// Is file inside root? (C:\temp\fototest, not C:\temp\fototest2)
		const inRoot = (file, root) => file.startsWith(root) && (/[\\/]$/.test(root) || /[\\/]/.test(file.charAt(root.length)));
		// Shown from the photo or video folder's own name on (pix/2026/..., vids/2026/...).
		const shortPath = (file, roots) => {
			const root = roots.find((r) => inRoot(file, r));
			if (!root) return file;
			const parent = root.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
			return file.slice(parent.length).replace(/^[\\/]/, '');
		};

		let afterLoad = false;
		check.addEventListener('click', async () => {
			check.disabled = true;
			check.textContent = 'Checking…';
			body.replaceChildren(el('p', { className: 'muted', textContent: afterLoad ? 'Looking up the copies…' : 'Checking whether the folders changed since the last load…' }));
			try {
				const r = await post('/api/duplicates/scan', { afterLoad });
				if (r.import) {
					// Folders changed since the last load: load the photos, then come back and check.
					try { sessionStorage.setItem(RECHECK, '1'); } catch {}
					closeSettings();
					showLoading(r.import);
					return;
				}
				if (!r.groups.length) {
					body.replaceChildren(el('p', { className: 'ok-text', textContent: `No duplicates: all ${numFmt.format(r.files)} photos and videos are there once.` }));
					return;
				}
				const list = el('div', { className: 'dup-list' }, r.groups.slice(0, 300).map((g) => el('div', { className: 'dup-group' }, [
					el('p', { className: 'muted', textContent: `${g.extra.length + 1} copies, ${bytes(g.size)} each` }),
					el('ul', {}, [
						el('li', { className: 'dup-keep', textContent: `Keep: ${shortPath(g.keep, r.roots)}`, title: g.keep }),
						...g.extra.map((f) => el('li', { className: 'dup-extra', textContent: `Move: ${shortPath(f, r.roots)}`, title: f }))
					])
				])));
				if (r.groups.length > 300) list.append(el('p', { className: 'muted', textContent: `And ${numFmt.format(r.groups.length - 300)} more: npm run duplicates lists them all.` }));

				const move = el('button', { type: 'button', className: 'btn primary', textContent: `Move ${numFmt.format(r.extra)} extra cop${r.extra === 1 ? 'y' : 'ies'} aside…` });
				// Only the folders that will really get a moved file.
				const where = r.trashFolders.filter((t, i) => r.groups.some((g) => g.extra.some((f) => inRoot(f, r.roots[i]))));
				move.addEventListener('click', () => {
					// Confirm step: says exactly what happens, nothing is deleted.
					const yes = el('button', { type: 'button', className: 'btn primary', textContent: 'Yes, move them' });
					const no = el('button', { type: 'button', className: 'btn', textContent: 'Cancel' });
					const confirmBox = el('div', { className: 'dup-confirm' }, [
						el('p', { textContent: `${numFmt.format(r.extra)} extra cop${r.extra === 1 ? 'y' : 'ies'} (${bytes(r.bytes)}) will be moved to:` }),
						el('ul', {}, where.map((w) => el('li', { textContent: w }))),
						el('p', { className: 'muted hint', textContent: 'Each copy is checked again first and only moved when it is still exactly the same as the one marked "Keep", which stays where it is. Nothing is deleted: check the moved files, then delete that folder yourself. Every move is listed in data/moves.tsv. After moving, the photos are loaded again.' }),
						el('div', { className: 'row-actions' }, [no, yes])
					]);
					no.addEventListener('click', () => { confirmBox.remove(); move.hidden = false; });
					yes.addEventListener('click', async () => {
						yes.disabled = true; no.disabled = true;
						yes.textContent = 'Moving…';
						try {
							const done = await post('/api/duplicates/move', { id: r.id });
							const lines = [el('p', { className: 'ok-text', textContent: `Moved ${numFmt.format(done.moved)} extra cop${done.moved === 1 ? 'y' : 'ies'} to ${done.trashFolders.join(', ') || r.trash}.` })];
							if (done.failed.length) {
								lines.push(el('p', { className: 'form-error', textContent: `${done.failed.length} not moved:` }),
									el('ul', { className: 'dup-failed' }, done.failed.slice(0, 50).map((f) => el('li', { textContent: f }))));
							}
							body.replaceChildren(...lines);
							if (done.import && done.import.state === 'running') {
								closeSettings();
								showLoading(done.import);
							}
						} catch (err) {
							confirmBox.replaceChildren(el('p', { className: 'form-error', textContent: err.message }));
						}
					});
					move.hidden = true;
					move.after(confirmBox);
					yes.focus();
				});

				body.replaceChildren(
					el('p', { textContent: `${numFmt.format(r.extra)} extra cop${r.extra === 1 ? 'y' : 'ies'} of ${numFmt.format(r.groups.length)} photo${r.groups.length === 1 ? '' : 's'} and videos, ${bytes(r.bytes)} in all. ` +
						'For each, half of a Live Photo is kept, then the copy in a named folder (not a date folder, nor dubbels or _Outs) with the original name.' }),
					list,
					move
				);
			} catch (err) {
				body.replaceChildren(el('p', { className: 'form-error', textContent: err.message }));
			} finally {
				check.disabled = false;
				check.textContent = 'Check again';
				afterLoad = false;
			}
		});
		const section = el('section', { className: 'set-section' }, [el('h3', { textContent: 'Duplicates' }), intro, check, body]);
		// Back after the load that a check started: check straight away, without loading again.
		let recheck = false;
		try { recheck = sessionStorage.getItem(RECHECK) === '1'; sessionStorage.removeItem(RECHECK); } catch {}
		if (recheck) {
			afterLoad = true;
			requestAnimationFrame(() => { section.scrollIntoView({ block: 'start' }); check.click(); });
		}
		return section;
	}

	// ---------- start over ----------

	// Settings → Start over: an empty database, as on the first day. Says what goes, needs
	// "start over" typed to go ahead, and can be undone from the backup it makes.
	function startOverSection(data, closeSettings) {
		const so = data.startOver || {};
		const box = el('div');
		const items = (data.items || 0) + (data.unplaced || 0);
		const empty = !items && !so.files;
		const go = el('button', { type: 'button', className: 'btn danger', textContent: 'Clean up and start over…', disabled: empty });
		go.addEventListener('click', () => {
			const typed = el('input', { type: 'text', id: 'startOverTyped', autocomplete: 'off', spellcheck: false, placeholder: 'start over' });
			const yes = el('button', { type: 'button', className: 'btn danger', textContent: 'Start over', disabled: true });
			const no = el('button', { type: 'button', className: 'btn', textContent: 'Cancel' });
			typed.addEventListener('input', () => { yes.disabled = typed.value.trim().toLowerCase() !== 'start over'; });
			const confirmBox = el('div', { className: 'dup-confirm' }, [
				el('p', { textContent: `This takes ${items ? `all ${numFmt.format(items)} photos and videos` : 'everything'} off the map, with the trips, favourites and captions, and forgets the list of files and their hashes. The pictures photomaps made for the map are deleted.` }),
				el('p', { className: 'muted hint', textContent: `Your own photos and videos are not touched, and the folders stay in the settings. A backup of the database goes to ${so.backupDir || 'the backup folder'}, and it can be put back from here. Loading everything again reads every file once more: on a NAS that takes hours.` }),
				el('label', { className: 'inline', htmlFor: 'startOverTyped' }, [el('span', { textContent: 'Type start over to confirm' }), typed]),
				el('div', { className: 'row-actions' }, [no, yes])
			]);
			no.addEventListener('click', () => { box.replaceChildren(); go.hidden = false; });
			yes.addEventListener('click', async () => {
				yes.disabled = true; no.disabled = true; typed.disabled = true;
				yes.textContent = 'Starting over…';
				try {
					await post('/api/start-over', { confirm: 'start over' });
					try { sessionStorage.removeItem('pm-intro'); } catch { /* fine */ }
					location.reload();
				} catch (err) {
					confirmBox.replaceChildren(el('p', { className: 'form-error', textContent: err.message }));
				}
			});
			go.hidden = true;
			box.replaceChildren(confirmBox);
			typed.focus();
		});

		// Undo: the newest Start over backup with photos in it.
		let restore = null;
		if (so.last) {
			const when = dateFmt.format(new Date(so.last.at));
			const put = el('button', { type: 'button', className: 'btn', textContent: 'Restore…' });
			const restoreBox = el('div');
			put.addEventListener('click', () => {
				const yes = el('button', { type: 'button', className: 'btn primary', textContent: 'Yes, restore' });
				const no = el('button', { type: 'button', className: 'btn', textContent: 'Cancel' });
				const confirmBox = el('div', { className: 'dup-confirm' }, [
					el('p', { textContent: `The map goes back to how it was on ${when}: ${numFmt.format(so.last.items)} photos and videos, with their favourites and captions.${items ? ` The ${numFmt.format(items)} on the map now are kept in a backup first.` : ''}` }),
					el('p', { className: 'muted hint', textContent: 'Then the photos are loaded, to make the pictures for the map again and to add what changed in your folders since.' }),
					el('div', { className: 'row-actions' }, [no, yes])
				]);
				no.addEventListener('click', () => { restoreBox.replaceChildren(); put.hidden = false; });
				yes.addEventListener('click', async () => {
					yes.disabled = true; no.disabled = true;
					yes.textContent = 'Restoring…';
					try {
						const result = await post('/api/start-over/restore', { name: so.last.name, confirm: 'restore' });
						closeSettings();
						showLoading(result.import);
					} catch (err) {
						confirmBox.replaceChildren(el('p', { className: 'form-error', textContent: err.message }));
					}
				});
				put.hidden = true;
				restoreBox.replaceChildren(confirmBox);
			});
			restore = el('div', {}, [
				el('p', { className: 'muted hint', textContent: `Undo the last start over: put back the ${numFmt.format(so.last.items)} photos and videos from ${when}.` }),
				put, restoreBox
			]);
		}

		return el('section', { className: 'set-section' }, [
			el('h3', { textContent: 'Start over' }),
			el('p', { className: 'muted hint', textContent: empty
				? 'photomaps is empty: there is nothing to clean up.'
				: 'Empties the map and its database, ready to load your photos from the start. Your photos and videos are not touched.' }),
			go, box, restore
		]);
	}

	// ---------- updates ----------

	// Settings → Updates: photomaps itself (a new .exe on GitHub, or a git pull for the server) and the photo tools.
	function updatesSection(data, closeSettings) {
		const body = el('div', { className: 'updates' });
		const check = el('button', { type: 'button', className: 'btn', textContent: 'Check for updates' });
		const toolLine = (name, t) => el('li', { className: t.found ? 'ok' : 'missing' }, [
			el('span', { className: 'tool-dot', ariaHidden: 'true' }),
			el('b', { textContent: name }),
			el('span', { className: 'muted', textContent: t.found ? ` ${t.text || 'found'}` : ` ${t.text || 'missing'}` })
		]);
		const intro = () => body.replaceChildren(
			el('p', { className: 'muted hint', textContent: `photomaps ${data.version || ''}. exiftool reads the dates and places of the photos; ffmpeg makes the pictures and videos.` }),
			el('ul', { className: 'tools-list' }, [
				toolLine('exiftool', { found: data.tools.exiftool, text: data.tools.exiftool ? 'ready' : data.tools.managed ? 'is downloaded the first time photos load' : 'missing: brew install exiftool' }),
				toolLine('ffmpeg', { found: data.tools.ffmpeg || data.tools.sips, text: data.tools.ffmpeg ? 'ready' : data.tools.managed ? 'is downloaded the first time photos load' : 'missing: brew install ffmpeg' })
			])
		);
		intro();
		check.addEventListener('click', async () => {
			check.disabled = true;
			check.textContent = 'Checking…';
			try {
				const u = await api('/api/updates');
				drawUpdates(body, u, data, closeSettings);
				remember(u);
			} catch (err) {
				body.append(el('p', { className: 'form-error', textContent: err.message }));
			} finally {
				check.disabled = false;
				check.textContent = 'Check again';
			}
		});
		return el('section', { className: 'set-section' }, [el('h3', { textContent: 'Updates' }), body, check]);
	}

	function drawUpdates(body, u, data, closeSettings) {
		const rows = [];
		const app = u.app || {};
		if (app.error) rows.push(el('p', { className: 'muted', textContent: `photomaps ${app.current}: could not check (${app.error}).` }));
		else if (app.update) {
			rows.push(el('p', {}, [
				el('b', { textContent: `photomaps ${app.latest} is out` }),
				el('span', { className: 'muted', textContent: ` (you have ${app.current}). ` }),
				native ? el('button', { type: 'button', className: 'btn primary small', textContent: 'Download it', on: { click: () => native.openRelease(app.download || app.url) } }) : null
			]));
			rows.push(el('p', { className: 'muted hint', textContent: native
				? 'Close photomaps, and put the new .exe in place of the old one. The photos, favourites and captions stay.'
				: 'In the photomaps folder: git pull, then restart photomaps (see the README). The photos, favourites and captions stay.' }));
		} else rows.push(el('p', { className: 'muted', textContent: `photomaps ${app.current} is the newest version.` }));

		const t = u.tools || {};
		const items = [];
		let anyUpdate = false;
		for (const name of ['exiftool', 'ffmpeg']) {
			const x = t[name] || {};
			let text;
			if (t.managed) {
				if (x.error) text = `${x.installed || 'not downloaded yet'}; could not check for a newer one`;
				else if (x.update) { anyUpdate = true; text = x.installed ? `${x.installed} → ${x.latest} is available` : `${x.latest} will be downloaded`; }
				else text = `${x.installed} (newest)`;
			} else {
				text = x.running ? `${x.running} (update it with brew upgrade ${name})` : `missing: brew install ${name}`;
			}
			items.push(el('li', { className: (t.managed ? x.installed : x.running) ? 'ok' : 'missing' }, [
				el('span', { className: 'tool-dot', ariaHidden: 'true' }), el('b', { textContent: name }), el('span', { className: 'muted', textContent: ` ${text}` })
			]));
		}
		rows.push(el('ul', { className: 'tools-list' }, items));
		if (anyUpdate) {
			const go = el('button', { type: 'button', className: 'btn primary', textContent: 'Update the photo tools' });
			go.addEventListener('click', async () => {
				go.disabled = true;
				try {
					const status = await post('/api/tools/update');
					closeSettings();
					showLoading(status);
				} catch (err) {
					go.disabled = false;
					body.append(el('p', { className: 'form-error', textContent: err.message }));
				}
			});
			rows.push(go);
		}
		body.replaceChildren(...rows);
	}

	// Once a day the app looks for updates by itself and says so in a small note.
	function remember(u) {
		try { localStorage.setItem('pm-update-check', String(Date.now())); } catch { /* fine */ }
		return u;
	}

	async function autoCheck() {
		let last = 0;
		try { last = Number(localStorage.getItem('pm-update-check')) || 0; } catch { /* fine */ }
		if (Date.now() - last < 20 * 3600 * 1000) return;
		try {
			const u = remember(await api('/api/updates'));
			const tools = u.tools || {};
			const toolUpdate = tools.managed && ['exiftool', 'ffmpeg'].some((n) => tools[n] && tools[n].installed && tools[n].update);
			if (u.app && u.app.update) toast(`photomaps ${u.app.latest} is out.`, 'Settings', () => openSettings());
			else if (toolUpdate) toast('Newer photo tools are available.', 'Settings', () => openSettings());
		} catch {
			// offline: try again next time
		}
	}

	function toast(text, label, action) {
		const box = document.getElementById('toast');
		if (!box) return;
		box.replaceChildren(
			el('span', { textContent: text }),
			label ? el('button', { type: 'button', className: 'btn small', textContent: label, on: { click: () => { box.hidden = true; action(); } } }) : null,
			el('button', { type: 'button', className: 'icon-btn small', textContent: '×', ariaLabel: 'Close', on: { click: () => { box.hidden = true; } } })
		);
		box.hidden = false;
	}

	// ---------- import a disk ----------

	let importOpen = false;

	async function openImport({ welcome = false } = {}) {
		if (importOpen) return;
		importOpen = true;
		const card = el('div', { className: 'modal glass-card import' }, el('p', { className: 'muted', textContent: 'Loading…' }));
		const overlay = el('div', { className: 'modal-back', role: 'dialog', ariaModal: 'true', ariaLabel: 'Import a disk' }, card);
		const close = () => {
			overlay.remove();
			importOpen = false;
		};
		trapFocus(overlay, close);
		document.body.append(overlay);

		let data;
		try {
			data = await api('/api/settings');
		} catch (err) {
			card.replaceChildren(el('p', { className: 'form-error', textContent: err.message }),
				el('button', { type: 'button', className: 'btn', textContent: 'Close', on: { click: close } }));
			return;
		}

		const sources = [];
		const dest = { photos: data.photoDest, videos: data.videoDest };
		// A folder that OneDrive syncs: the copies get uploaded. Said under the folder, not stopped.
		const oneDrive = (data.oneDrive || []).map((d) => d.toLowerCase().replace(/[\\/]+$/, ''));
		const inOneDrive = (dir) => {
			const d = String(dir || '').toLowerCase();
			return oneDrive.some((root) => d === root || d.startsWith(root + '\\') || d.startsWith(root + '/'));
		};
		const error = el('p', { className: 'form-error', role: 'alert', hidden: true });
		const go = el('button', { type: 'button', className: 'btn primary', textContent: 'Copy and show on the map', disabled: true });
		const byDate = el('input', { type: 'checkbox', checked: data.byDate !== false, id: 'impByDate' });

		const sourceBox = el('div', { className: 'folder-list' });
		const drawSources = () => {
			sourceBox.replaceChildren(
				...sources.map((src, i) => el('div', { className: 'folder-row' }, [
					el('span', { className: 'fp-icon disk', ariaHidden: 'true' }),
					el('span', { className: 'folder-path', title: src.path }, [
						el('b', { textContent: src.path.split(/[\\/]/).filter(Boolean).pop() || src.path }),
						el('small', { className: 'muted', textContent: src.count || 'Counting photos and videos…' })
					]),
					el('button', { type: 'button', className: 'icon-btn small', textContent: '×', ariaLabel: `Remove ${src.path}`, title: 'Remove',
						on: { click: () => { sources.splice(i, 1); drawSources(); } } })
				])),
				el('button', { type: 'button', className: sources.length ? 'btn add' : 'btn primary add big', textContent: sources.length ? '+ Add another disk or folder' : 'Choose the disk…', on: { click: addSource } })
			);
			go.disabled = !sources.length;
		};

		async function addSource() {
			// Opens where the last disk was chosen (the folder above it), not in Downloads.
			let start = sources.length ? sources[sources.length - 1].path : undefined;
			if (!start) { try { start = localStorage.getItem(LAST_DISK) || undefined; } catch {} }
			const dir = await pickFolder(start, 'Choose the disk (or folder) with the photos and videos');
			if (!dir || sources.some((s) => s.path === dir)) return;
			try { localStorage.setItem(LAST_DISK, dir.replace(/[\\/][^\\/]+[\\/]?$/, '').replace(/^([A-Za-z]:)$/, '$1\\') || dir); } catch {}
			const src = { path: dir, count: '' };
			sources.push(src);
			drawSources();
			try {
				const c = await api(`/api/count?path=${encodeURIComponent(dir)}`);
				const bits = [];
				bits.push(`${numFmt.format(c.photos)} photo${c.photos === 1 ? '' : 's'}`);
				bits.push(`${numFmt.format(c.videos)} video${c.videos === 1 ? '' : 's'}`);
				src.count = `${bits.join(', ')}${c.partial ? ' or more' : ''} · ${bytes(c.bytes)}${c.photos + c.videos ? '' : ' (none found here)'}`;
			} catch (err) {
				src.count = err.message;
			}
			drawSources();
		}

		const destRow = (kind, label) => {
			const row = el('div', { className: 'folder-row dest' });
			const draw = () => row.replaceChildren(
				el('span', { className: 'fp-icon folder', ariaHidden: 'true' }),
				el('span', { className: 'folder-path', title: dest[kind] }, [
					el('b', { textContent: label }),
					el('small', { className: 'muted', textContent: dest[kind] }),
					inOneDrive(dest[kind]) ? el('small', { className: 'warn-text', textContent: 'OneDrive syncs this folder, so every copy is uploaded too.' }) : null
				]),
				el('button', { type: 'button', className: 'btn small', textContent: 'Change…', on: { click: async () => {
					const dir = await pickFolder(dest[kind], `Where should the ${kind} go?`);
					if (dir) { dest[kind] = dir; draw(); }
				} } })
			);
			draw();
			return row;
		};

		go.addEventListener('click', async () => {
			error.hidden = true;
			go.disabled = true;
			try {
				const status = await api('/api/copy', { method: 'POST', body: JSON.stringify({
					sources: sources.map((s) => s.path), photoDest: dest.photos, videoDest: dest.videos, byDate: byDate.checked
				}) });
				close();
				showLoading(status);
			} catch (err) {
				error.textContent = err.message;
				error.hidden = false;
				go.disabled = false;
			}
		});

		drawSources();
		card.replaceChildren(
			el('header', { className: 'modal-head' }, [
				el('div', {}, [
					el('h2', { textContent: welcome ? 'Welcome to photomaps' : 'Import a disk' }),
					el('p', { className: 'muted', textContent: 'Copies the photos and videos from a disk, USB stick or memory card to this computer, and puts every one with a location on the map. The disk itself is only read.' })
				]),
				welcome ? null : el('button', { type: 'button', className: 'icon-btn', ariaLabel: 'Close', textContent: '×', on: { click: close } })
			]),
			el('div', { className: 'modal-body' }, [
				el('section', { className: 'set-section' }, [el('h3', { textContent: '1. From' }), sourceBox]),
				el('section', { className: 'set-section' }, [
					el('h3', { textContent: '2. To' }),
					el('div', { className: 'folder-list' }, [destRow('photos', 'Photos'), destRow('videos', 'Videos')]),
					el('label', { className: 'switch', htmlFor: 'impByDate' }, [
						byDate,
						el('span', {}, [el('b', { textContent: 'Sort by year and month' }),
							el('span', { className: 'muted', textContent: 'Puts them in folders like 2024 › 2024-07. Off: keeps the folders as they are on the disk.' })])
					]),
					el('p', { className: 'muted hint', textContent: 'Nothing is overwritten. Photos that are already there are skipped, so importing the same disk again only copies what is new.' })
				]),
				error
			]),
			el('footer', { className: 'modal-foot' }, [
				welcome ? el('button', { type: 'button', className: 'btn link', textContent: 'Photos already on this computer?', on: { click: () => { close(); openSettings({ welcome: true }); } } }) : null,
				el('span', { className: 'spacer' }),
				welcome ? null : el('button', { type: 'button', className: 'btn', textContent: 'Cancel', on: { click: close } }),
				go
			])
		);
		go.focus();
	}

	// ---------- the corner: loading goes on while the map is shown ----------

	let corner = null;

	function showCorner(first) {
		if (corner) return;
		const box = document.getElementById('corner');
		if (!box) return;
		const label = el('span', { className: 'cn-label' });
		const count = el('span', { className: 'cn-count muted' });
		const fill = el('div', { className: 'ld-fill' });
		const track = el('div', { className: 'ld-track', role: 'progressbar', ariaValueMin: 0, ariaValueMax: 100 }, fill);
		const more = el('button', { type: 'button', className: 'btn small', textContent: 'Details', on: { click: () => { stopCorner(false); showLoading(null, { fromCorner: true }); } } });
		box.replaceChildren(el('div', { className: 'cn-head' }, [label, el('span', { className: 'spacer' }), more]), track, count);
		box.hidden = false;
		document.body.classList.add('importing');
		let timer = null;

		function draw(s) {
			const phases = s.phases || [];
			const phase = phases.find((p) => p.id === s.phase);
			if (s.state === 'running') {
				label.textContent = phase ? phase.label : 'Working…';
				if (s.total > 0) {
					const pct = Math.min(100, (s.done / s.total) * 100);
					track.classList.remove('busy');
					fill.style.width = `${pct.toFixed(1)}%`;
					count.textContent = s.unit === 'bytes' ? `${bytes(s.done)} of ${bytes(s.total)}` : `${numFmt.format(s.done)} of ${numFmt.format(s.total)}`;
				} else {
					track.classList.add('busy');
					fill.style.width = '';
					count.textContent = '';
				}
				return;
			}
			clearInterval(timer);
			track.classList.remove('busy');
			if (s.state === 'done') {
				label.textContent = 'All done';
				fill.style.width = '100%';
				count.textContent = `${numFmt.format((s.summary && s.summary.total) || 0)} on the map`;
				setTimeout(() => location.reload(), 1200);
			} else {
				label.textContent = s.state === 'stopped' ? 'Stopped' : 'Could not finish';
				count.textContent = s.error || '';
				box.classList.add('failed');
			}
		}

		async function poll() {
			try { draw(await api('/api/import')); } catch { /* try again */ }
		}
		function stopCorner(hideBox = true) {
			clearInterval(timer);
			if (hideBox) {
				box.hidden = true;
				document.body.classList.remove('importing');
			}
			corner = null;
		}
		corner = { stop: stopCorner };
		if (first) draw(first);
		timer = setInterval(poll, 1000);
	}

	// The loading screen makes way for the map once the places are known (after reading the dates
	// and places): the rest goes on in the corner.
	const EARLY_AFTER = 'read';
	let earlyDone = null;   // the import (its start time) that already went to the corner

	const ORDER = ['tools', 'copy', 'find', 'sort', 'read', 'hash', 'dates', 'pictures', 'videos', 'places', 'save'];
	function pastChecks(s) {
		return s.state === 'running' && ORDER.indexOf(s.phase) > ORDER.indexOf(EARLY_AFTER);
	}

	function toCorner(s) {
		earlyDone = s.started;
		if (corner) corner.stop(false);
		corner = null;
		showCorner(s);
		if (window.photoMap && window.photoMap.showEarly) window.photoMap.showEarly();
	}

	// ---------- loading screen ----------

	let loading = null;

	function showLoading(first, { fromCorner = false } = {}) {
		if (loading) return;
		if (corner) corner.stop();
		const bar = el('div', { className: 'ld-fill' });
		const track = el('div', { className: 'ld-track', role: 'progressbar', ariaValueMin: 0, ariaValueMax: 100 }, bar);
		const title = el('h2', { textContent: 'Loading your photos' });
		const phaseText = el('p', { className: 'ld-phase' });
		const count = el('p', { className: 'ld-count' });
		const detail = el('p', { className: 'ld-detail muted' });
		const steps = el('ol', { className: 'ld-steps' });
		const time = el('span', { className: 'muted' });
		const notes = el('details', { className: 'ld-notes', hidden: true });
		const mosaic = el('div', { className: 'ld-mosaic', ariaHidden: 'true' });
		const stop = el('button', { type: 'button', className: 'btn', textContent: 'Stop' });
		const hide = el('button', { type: 'button', className: 'btn', textContent: 'Show the map', title: 'Keep loading in the corner and look at the map', hidden: true });
		const actions = el('div', { className: 'ld-actions' }, [time, el('span', { className: 'spacer' }), hide, stop]);
		const card = el('div', { className: 'ld-card glass-card', ariaLive: 'polite' }, [
			el('span', { className: 'ld-mark brand-mark', ariaHidden: 'true' }), title, phaseText, track, count, detail, steps, notes, actions
		]);
		const overlay = el('div', { className: 'loading', role: 'dialog', ariaModal: 'true', ariaLabel: 'Loading your photos' }, [mosaic, card]);
		trapFocus(overlay, null);
		document.body.append(overlay);
		stop.focus();

		const shown = new Set();
		let timer = null;
		let finished = false;
		let last = first || null;

		hide.addEventListener('click', () => {
			if (!last || last.state !== 'running') return;
			closeLoading();
			toCorner(last);
		});

		stop.addEventListener('click', async () => {
			if (finished) return;
			stop.disabled = true;
			stop.textContent = 'Stopping…';
			try {
				await post('/api/import/stop');
			} catch (err) {
				detail.textContent = err.message;
				stop.disabled = false;
				stop.textContent = 'Stop';
			}
		});

		function addThumbs(list) {
			for (const src of list || []) {
				if (shown.has(src) || !/^\/media\/photos\/[0-9a-f]{16}\.t\.jpg$/.test(src)) continue;
				shown.add(src);
				const img = el('img', { src, alt: '', decoding: 'async' });
				img.addEventListener('load', () => img.classList.add('in'));
				mosaic.prepend(img);
				while (mosaic.children.length > 60) mosaic.lastChild.remove();
			}
		}

		// The notes list is only redrawn when the notes change, so it keeps its scroll position
		// (and stays at the bottom if you were reading the newest note).
		const notesTitle = el('summary');
		const notesList = el('ul');
		notes.append(notesTitle, notesList);
		let notesKey = '';
		function drawNotes(messages) {
			const key = messages.join('\n');
			if (!messages.length || key === notesKey) return;
			notesKey = key;
			notes.hidden = false;
			notesTitle.textContent = `Notes (${messages.length})`;
			const atBottom = notesList.scrollHeight - notesList.scrollTop - notesList.clientHeight < 4;
			const top = notesList.scrollTop;
			notesList.replaceChildren(...messages.map((m) => el('li', { textContent: m })));
			notesList.scrollTop = atBottom ? notesList.scrollHeight : top;
		}

		function draw(s) {
			last = s;
			// Past the checks: the map opens, and loading goes on in the corner.
			if (!fromCorner && pastChecks(s) && earlyDone !== s.started) {
				closeLoading();
				toCorner(s);
				return;
			}
			hide.hidden = !pastChecks(s);
			const phases = s.phases || [];
			const index = Math.max(0, phases.findIndex((p) => p.id === s.phase));
			steps.replaceChildren(...phases.map((p, i) => {
				const stateClass = s.state === 'done' || i < index ? 'done' : i === index && s.state === 'running' ? 'now' : '';
				return el('li', { className: stateClass, textContent: p.label });
			}));
			time.textContent = s.elapsed ? `Time: ${clock(s.elapsed)}` : '';
			addThumbs(s.recent);

			drawNotes(s.messages || []);

			if (s.state === 'running') {
				const phase = phases[index];
				phaseText.textContent = phase ? `${phase.label}…` : 'Working…';
				if (s.total > 0) {
					const pct = Math.min(100, (s.done / s.total) * 100);
					track.classList.remove('busy');
					bar.style.width = `${pct.toFixed(1)}%`;
					track.setAttribute('aria-valuenow', String(Math.round(pct)));
					count.textContent = s.unit === 'bytes'
						? `${bytes(s.done)} of ${bytes(s.total)}`
						: `${numFmt.format(s.done)} of ${numFmt.format(s.total)}`;
				} else {
					track.classList.add('busy');
					bar.style.width = '';
					track.removeAttribute('aria-valuenow');
					count.textContent = s.phase === 'find' && s.done ? `${numFmt.format(s.done)} files found` : '';
				}
				detail.textContent = s.detail || '';
				return;
			}

			// Finished: done, stopped or failed.
			finished = true;
			clearInterval(timer);
			track.classList.remove('busy');
			detail.textContent = '';
			if (s.state === 'done') {
				const sum = s.summary || {};
				title.textContent = 'All done';
				hide.hidden = true;
				bar.style.width = '100%';
				const trips = sum.trips || 0;
				phaseText.textContent = `${numFmt.format(sum.total || 0)} photo${sum.total === 1 ? '' : 's'} and videos on the map, ${numFmt.format(trips)} trip${trips === 1 ? '' : 's'}` +
					`${sum.unplaced ? `, ${numFmt.format(sum.unplaced)} without a location (under "No location")` : ''}.`;
				const bits = [];
				if (sum.copied) bits.push(`${numFmt.format(sum.copied.copied)} copied from the disk${sum.copied.skipped ? ` (${numFmt.format(sum.copied.skipped)} were already there)` : ''}`);
				const dup = sum.copied && sum.copied.duplicates;
				if (dup && dup.onDisk) bits.push(`${numFmt.format(dup.onDisk)} duplicate${dup.onDisk === 1 ? '' : 's'} on the disk, copied once (see Notes)`);
				if (dup && dup.alreadyThere) bits.push(`${numFmt.format(dup.alreadyThere)} already in the destination under another name, not copied (see Notes)`);
				if (sum.toolsUpdated && sum.toolsUpdated.length) bits.push(`updated ${sum.toolsUpdated.join(' and ')}`);
				bits.push(`${numFmt.format(sum.added || 0)} new on the map`);
				if (sum.moved) bits.push(`${numFmt.format(sum.moved)} moved to their own folder`);
				if (sum.removed) bits.push(`${numFmt.format(sum.removed)} taken off the map`);
				if (sum.recognised) bits.push(`${numFmt.format(sum.recognised)} found again at a new place`);
				if (sum.skipped) bits.push(`${numFmt.format(sum.skipped)} could not be read`);
				if (sum.duplicates) bits.push(`${numFmt.format(sum.duplicates)} exact copies (see Settings)`);
				count.textContent = bits.join(' · ');
				if (!sum.total) {
					// Nothing on the map: say why, and do not go back to the start as if nothing happened.
					title.textContent = 'No photos on the map';
					phaseText.textContent = emptyReason(sum.lastImport) || 'The import is done, but none of the photos and videos could be put on the map.';
					card.classList.add('failed');
					if (!notes.hidden) notes.open = true;
					const settingsBtn = el('button', { type: 'button', className: 'btn', textContent: 'Settings', on: { click: () => { closeLoading(); openSettings(); } } });
					const ok = el('button', { type: 'button', className: 'btn primary', textContent: 'OK', on: { click: () => location.reload() } });
					actions.replaceChildren(...[time, el('span', { className: 'spacer' }), dataFolderButton(), settingsBtn, ok].filter(Boolean));
					ok.focus();
					return;
				}
				const show = el('button', { type: 'button', className: 'btn primary', textContent: 'Show the map', on: { click: () => location.reload() } });
				actions.replaceChildren(time, el('span', { className: 'spacer' }), show);
				show.focus();
				if (!sum.skipped && !(s.messages && s.messages.length)) setTimeout(() => location.reload(), 2500);
			} else {
				title.textContent = s.state === 'stopped' ? 'Stopped' : 'Could not load the photos';
				phaseText.textContent = s.error || '';
				count.textContent = '';
				card.classList.add('failed');
				const back = el('button', { type: 'button', className: 'btn primary', textContent: 'Settings', on: { click: () => { closeLoading(); openSettings(); } } });
				const closeBtn = el('button', { type: 'button', className: 'btn', textContent: 'Close', on: { click: closeLoading } });
				actions.replaceChildren(time, el('span', { className: 'spacer' }), closeBtn, back);
				back.focus();
			}
		}

		function closeLoading() {
			clearInterval(timer);
			overlay.remove();
			loading = null;
		}

		async function poll() {
			try {
				draw(await api('/api/import'));
			} catch (err) {
				detail.textContent = `Waiting for the server… (${err.message})`;
			}
		}
		loading = { close: closeLoading };
		if (first) draw(first);
		poll();
		timer = setInterval(poll, 1000);
	}

	// On page load: an import may already be running (started here, in another tab, or by npm run import).
	async function checkImport() {
		try {
			const status = await api('/api/import');
			if (status.state === 'running') {
				if (pastChecks(status)) toCorner(status);
				else showLoading(status);
				return true;
			}
		} catch {
			// no API: plain static copy of the page
		}
		return false;
	}

	// ---------- an empty map: why, and what to do ----------

	// Why the last import put nothing on the map, in one or two sentences.
	function emptyReason(last) {
		if (!last) return '';
		const n = (x) => numFmt.format(x || 0);
		if (!last.files) return 'No photos or videos were found in the chosen folders.';
		const parts = [];
		if (last.unread) {
			parts.push(`${n(last.unread)} of the ${n(last.files)} photos and videos could not be read. ${native ? 'The log in the data folder says more.' : 'The notes of the import say more.'}`);
		}
		if (last.noPlace) {
			parts.push(last.noPlace === last.files
				? (last.files === 1 ? "The photo or video has no location (GPS) in it." : `None of the ${n(last.files)} photos and videos has a location (GPS) in it.`)
				: `${n(last.noPlace)} of the ${n(last.files)} photos and videos have no location (GPS) in them.`);
			parts.push('Only photos with a location can be shown on the map; the others are under "No location". On a phone, turn on location in the camera settings.');
		}
		return parts.join(' ');
	}

	// "Open the data folder" (with the log), only in the app: a browser cannot open folders.
	function dataFolderButton() {
		if (!native || !native.info || !native.showFolder) return null;
		return el('button', { type: 'button', className: 'btn', textContent: 'Open the log folder', on: { click: async () => {
			const info = await native.info();
			if (info && info.data) native.showFolder(info.data);
		} } });
	}

	window.photoLibrary = { openSettings, openImport, checkImport, showLoading, emptyReason, dataFolderButton };

	// A duplicates check loaded the photos first: open Settings again to finish the check.
	try {
		if (sessionStorage.getItem(RECHECK) === '1') window.addEventListener('load', () => setTimeout(() => openSettings(), 600));
	} catch {}
	// The running version next to the name, so it is clear which photomaps this is.
	fetch('/api/version', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).then((d) => {
		const tag = document.getElementById('appVersion');
		if (!tag || !d || !d.version) return;
		tag.textContent = `v${d.version}`;
		tag.title = `photomaps ${d.version}. Settings → Updates checks for a newer one.`;
	}, () => {});
	setTimeout(autoCheck, 5000);
})();
