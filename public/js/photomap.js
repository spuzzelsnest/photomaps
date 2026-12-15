'use strict';

// photomaps: your geotagged photos and videos from /api/photos
// (loaded into the database by lib/importer.js). Everything from the data is put on the page
// as text or as checked /media/photos/ paths, never as HTML.

(function () {
	const $ = (id) => document.getElementById(id);
	const MEDIA = /^\/media\/photos\/[0-9a-f]+\.(t\.jpg|jpg|mp4)$/;
	const media = (value) => (MEDIA.test(String(value)) ? value : '');
	const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
	const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
	const numFmt = new Intl.NumberFormat('en-GB');
	// "1 trip", "2 trips"
	const plural = (n, one, many = `${one}s`) => `${numFmt.format(n)} ${n === 1 ? one : many}`;
	// "8 photos", "7 photos and 1 video", "1 video": photos and videos counted apart.
	const mediaCount = (items) => {
		const videos = items.filter((i) => i.type === 'video').length;
		const photos = items.length - videos;
		if (!videos) return plural(photos, 'photo');
		if (!photos) return plural(videos, 'video');
		return `${plural(photos, 'photo')} and ${plural(videos, 'video')}`;
	};

	const state = {
		items: [],
		unplaced: [],    // photos and videos without a location: not on the map, under "No location"
		trips: [],
		months: [],      // 'YYYY-MM' for every month from first to last photo
		from: 0,
		to: 0,
		filter: null,    // { label, ids: Set, fit: bool, trip }
		visible: [],
		heat: false,
		route: false,
		notes: {},       // id -> { fav, caption } from /api/notes
		notesOn: false   // false when the server has no notes API (read-only)
	};

	let map, cluster, heatLayer, routeLayer;

	// ---------- helpers ----------

	function el(tag, props = {}, children = []) {
		const node = document.createElement(tag);
		for (const [key, value] of Object.entries(props)) {
			if (key === 'dataset') Object.assign(node.dataset, value);
			else if (key === 'on') for (const [ev, fn] of Object.entries(value)) node.addEventListener(ev, fn);
			else node[key] = value;
		}
		node.append(...[].concat(children).filter((c) => c !== null && c !== undefined));
		return node;
	}

	function thumbImg(item, alt = '') {
		return el('img', { src: media(item.thumb) || media(item.image), alt, loading: 'lazy', decoding: 'async' });
	}

	function day(item) {
		return item.taken ? dateFmt.format(new Date(item.taken.slice(0, 10))) : 'No date';
	}

	function placeOf(item) {
		if (item.lat == null) return 'No location';
		const where = [item.place, item.country].filter(Boolean).join(', ') || 'Unknown place';
		// No GPS in the file: the place comes from the #trip folder it is in.
		return item.placedBy === 'trip' ? `${where} (trip folder)` : where;
	}

	// A trip's photos and videos: those on the map, then those without a place.
	function tripItems(trip) {
		return [...state.items, ...state.unplaced].filter((i) => i.trip === trip.id);
	}

	function flag(code) {
		return /^[A-Z]{2}$/.test(code || '') ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '';
	}

	function note(item) {
		return state.notes[item.id] || {};
	}

	function caption(item) {
		return note(item).caption || '';
	}

	async function saveNote(item, patch) {
		const before = state.notes[item.id];
		const next = { ...note(item), ...patch };
		if (!next.fav) delete next.fav;
		if (!next.caption) delete next.caption;
		if (Object.keys(next).length) state.notes[item.id] = next; else delete state.notes[item.id];
		try {
			const response = await fetch(`/api/notes/${encodeURIComponent(item.id)}`, {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(patch)
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			return true;
		} catch (err) {
			console.error('Could not save the note:', err);
			if (before) state.notes[item.id] = before; else delete state.notes[item.id];
			return false;
		}
	}

	async function toggleFav(item) {
		if (!state.notesOn) return;
		const ok = await saveNote(item, { fav: !note(item).fav });
		const marker = markers.get(item.id);
		if (marker) marker.setIcon(pinIcon(item));
		if (!$('lightbox').hidden && lb.list[lb.index] === item) showFavState(item);
		if (!ok) flashSaved('Not saved');
		if (currentTab === 'favs') showTab('favs');
	}

	function monthLabel(key) {
		return key ? monthFmt.format(new Date(`${key}-01`)) : '';
	}

	// ---------- filtering ----------

	function inRange(item) {
		const full = state.from === 0 && state.to === state.months.length - 1;
		if (!item.taken) return full;
		const m = item.taken.slice(0, 7);
		return m >= state.months[state.from] && m <= state.months[state.to];
	}

	function computeVisible() {
		state.visible = state.items.filter((item) => inRange(item) && (!state.filter || state.filter.ids.has(item.id)));
	}

	function render({ fit = false, fly = false } = {}) {
		computeVisible();
		cluster.clearLayers();
		cluster.addLayers(state.visible.map(markerFor));
		if (state.heat) heatLayer.setLatLngs(state.visible.map((i) => [i.lat, i.lng]));
		drawRoute();
		drawBars();
		updateLabels();
		if (fit && state.visible.length) {
			const bounds = L.latLngBounds(state.visible.map((i) => [i.lat, i.lng]));
			if (fly) map.flyToBounds(bounds, { ...fitPadding(), maxZoom: 15, duration: 1.8 });
			else map.fitBounds(bounds, { ...fitPadding(), maxZoom: 15 });
		}
	}

	// Keep fitted photos clear of the side panel, the tool bar and the timeline.
	function fitPadding() {
		const side = $('side');
		const wide = window.innerWidth > 760 && !side.classList.contains('closed');
		return {
			paddingTopLeft: [wide ? side.offsetWidth + 50 : 40, 70],
			paddingBottomRight: [70, (wide ? 0 : window.innerHeight * 0.46) + 130]
		};
	}

	function setFilter(filter) {
		state.filter = filter;
		$('filter').hidden = !filter;
		$('filterText').textContent = filter ? filter.label : '';
		if (filter?.trip) setTool('routeBtn', true);
		render({ fit: true });
		markActiveTrip();
	}

	function updateLabels() {
		const total = state.items.length;
		const shown = state.visible.length;
		const countries = new Set(state.items.map((i) => i.country).filter(Boolean)).size;
		$('summary').textContent = shown === total
			? `${mediaCount(state.items)} · ${plural(countries, 'country', 'countries')} · ${plural(state.trips.length, 'trip')}`
			: `${numFmt.format(shown)} of ${numFmt.format(total)} shown`;
		$('tlFirst').textContent = monthLabel(state.months[0]);
		$('tlLast').textContent = monthLabel(state.months[state.months.length - 1]);
		const a = monthLabel(state.months[state.from]);
		const b = monthLabel(state.months[state.to]);
		$('tlRange').textContent = a === b ? a : `${a} – ${b}`;
	}

	// ---------- markers ----------

	const markers = new Map();
	function markerFor(item) {
		if (markers.has(item.id)) return markers.get(item.id);
		const marker = L.marker([item.lat, item.lng], { icon: pinIcon(item), keyboard: true, alt: placeOf(item) });
		marker.item = item;
		marker.bindTooltip(`${day(item)} · ${item.place || ''}${item.placedBy === 'trip' ? ' (trip folder)' : ''}`, { className: 'tip', direction: 'top', offset: [0, -24] });
		marker.on('click', () => openLightbox(state.visible, state.visible.indexOf(item)));
		markers.set(item.id, marker);
		return marker;
	}

	function pinIcon(item) {
		const inner = el('div', { className: 'pin-in' });
		inner.style.backgroundImage = `url("${media(item.thumb) || media(item.image)}")`;
		const fav = note(item).fav ? ' fav' : '';
		const set = item.placedBy === 'trip' ? ' set' : '';
		return L.divIcon({ className: `pin ${item.type}${fav}${set}`, html: inner, iconSize: [46, 46], iconAnchor: [23, 23] });
	}

	function mosaicIcon(group) {
		const children = group.getAllChildMarkers();
		const count = children.length;
		const size = count < 10 ? 58 : count < 100 ? 68 : 80;
		const box = el('div', { className: 'mosaic-in' });
		const step = Math.max(1, Math.floor(count / 4));
		for (let i = 0; i < Math.min(4, count); i++) {
			const tile = el('i');
			const item = children[i * step].item;
			tile.style.backgroundImage = `url("${media(item.thumb) || media(item.image)}")`;
			box.append(tile);
		}
		box.append(el('b', { textContent: numFmt.format(count) }));
		return L.divIcon({ className: 'mosaic', html: box, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
	}

	// ---------- map ----------

	function esri(path, opts = {}) {
		return L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, ...opts });
	}

	function buildMap() {
		const attribution = 'Tiles &copy; Esri and its data providers';
		const dark = L.layerGroup([
			esri('Canvas/World_Dark_Gray_Base', { attribution, maxNativeZoom: 16 }),
			esri('Canvas/World_Dark_Gray_Reference', { maxNativeZoom: 16 })
		]);
		const streets = esri('World_Street_Map', { attribution });
		const satellite = L.layerGroup([
			esri('World_Imagery', { attribution }),
			esri('Reference/World_Boundaries_and_Places')
		]);
		map = L.map('map', { layers: [dark], zoomControl: false, worldCopyJump: true, minZoom: 2 });
		L.control.zoom({ position: 'topright' }).addTo(map);
		L.control.layers({ Dark: dark, Streets: streets, Satellite: satellite }, null, { position: 'topright' }).addTo(map);

		cluster = L.markerClusterGroup({
			showCoverageOnHover: false,
			zoomToBoundsOnClick: false,
			spiderfyOnMaxZoom: false,
			maxClusterRadius: 70,
			chunkedLoading: true,
			iconCreateFunction: mosaicIcon
		});
		cluster.on('clusterclick', (event) => {
			const group = event.layer;
			const bounds = group.getBounds();
			const tiny = bounds.getNorthEast().distanceTo(bounds.getSouthWest()) < 30;
			if (tiny || map.getZoom() >= map.getMaxZoom() - 1) {
				const items = group.getAllChildMarkers().map((m) => m.item).sort(byDate);
				openLightbox(items, 0);
			} else {
				map.fitBounds(bounds, fitPadding());
			}
		});
		map.addLayer(cluster);

		heatLayer = L.heatLayer([], {
			radius: 26, blur: 22, minOpacity: 0.35, maxZoom: 7,
			gradient: { 0.2: '#3b2f8f', 0.45: '#a64ca6', 0.7: '#ee6f57', 1: '#f5d04c' }
		});
		routeLayer = L.layerGroup().addTo(map);
	}

	function byDate(a, b) {
		return (a.taken || '9999').localeCompare(b.taken || '9999');
	}

	function drawRoute() {
		routeLayer.clearLayers();
		if (!state.route) return;
		const points = state.visible.filter((i) => i.taken).sort(byDate).map((i) => [i.lat, i.lng]);
		if (points.length < 2) return;
		L.polyline(points, { color: '#000', weight: 6, opacity: 0.35, interactive: false }).addTo(routeLayer);
		L.polyline(points, { color: '#f5b14c', weight: 2.5, opacity: 0.95, dashArray: '6 6', interactive: false }).addTo(routeLayer);
		L.circleMarker(points[0], { radius: 6, color: '#fff', weight: 2, fillColor: '#5ec8d8', fillOpacity: 1, interactive: false }).addTo(routeLayer);
		L.circleMarker(points[points.length - 1], { radius: 6, color: '#fff', weight: 2, fillColor: '#ee6f57', fillOpacity: 1, interactive: false }).addTo(routeLayer);
	}

	function setTool(id, on) {
		$(id).setAttribute('aria-pressed', String(on));
		if (id === 'heatBtn') {
			state.heat = on;
			if (on) {
				heatLayer.setLatLngs(state.visible.map((i) => [i.lat, i.lng]));
				map.addLayer(heatLayer);
				map.removeLayer(cluster);
			} else {
				map.removeLayer(heatLayer);
				map.addLayer(cluster);
			}
		}
		if (id === 'routeBtn') {
			state.route = on;
			drawRoute();
		}
	}

	// ---------- timeline ----------

	function buildTimeline() {
		const dated = state.items.filter((i) => i.taken).map((i) => i.taken.slice(0, 7));
		if (!dated.length) return;
		const first = dated.reduce((a, b) => (a < b ? a : b));
		const last = dated.reduce((a, b) => (a > b ? a : b));
		let [y, m] = first.split('-').map(Number);
		const months = [];
		for (;;) {
			const key = `${y}-${String(m).padStart(2, '0')}`;
			months.push(key);
			if (key >= last) break;
			m++;
			if (m > 12) { m = 1; y++; }
		}
		state.months = months;
		state.from = 0;
		state.to = months.length - 1;
		const counts = new Map(months.map((k) => [k, 0]));
		for (const k of dated) counts.set(k, counts.get(k) + 1);
		const max = Math.max(...counts.values());
		const bars = $('bars');
		bars.replaceChildren(...months.map((k) => {
			const bar = el('i', { title: `${monthLabel(k)}: ${counts.get(k)}` });
			bar.style.height = `${counts.get(k) ? Math.max(6, Math.sqrt(counts.get(k) / max) * 100) : 0}%`;
			return bar;
		}));
		for (const input of [$('from'), $('to')]) input.max = String(months.length - 1);
		$('from').value = '0';
		$('to').value = String(months.length - 1);

		let pending;
		const onInput = (event) => {
			let from = Number($('from').value);
			let to = Number($('to').value);
			if (from > to) {
				if (event.target.id === 'from') to = from; else from = to;
				$('from').value = String(from);
				$('to').value = String(to);
			}
			state.from = from;
			state.to = to;
			updateLabels();
			drawBars();
			cancelAnimationFrame(pending);
			pending = requestAnimationFrame(() => render());
		};
		$('from').addEventListener('input', onInput);
		$('to').addEventListener('input', onInput);
		$('play').addEventListener('click', togglePlay);
	}

	function setRange(from, to) {
		state.from = Math.max(0, from);
		state.to = Math.min(state.months.length - 1, to);
		$('from').value = String(state.from);
		$('to').value = String(state.to);
		render();
	}

	function drawBars() {
		[...$('bars').children].forEach((bar, i) => bar.classList.toggle('on', i >= state.from && i <= state.to));
	}

	let playTimer = null;
	function togglePlay() {
		if (playTimer) return stopPlay();
		const width = state.to - state.from < state.months.length - 1 ? state.to - state.from : 2;
		setRange(0, width);
		$('play').classList.add('playing');
		$('play').textContent = '❚❚';
		playTimer = setInterval(() => {
			if (state.to >= state.months.length - 1) return stopPlay();
			setRange(state.from + 1, state.to + 1);
		}, 450);
	}

	function stopPlay() {
		clearInterval(playTimer);
		playTimer = null;
		$('play').classList.remove('playing');
		$('play').textContent = '▶';
	}

	// ---------- side panel ----------

	let currentTab = 'trips';
	function showTab(name) {
		currentTab = name;
		for (const button of document.querySelectorAll('.tabs button')) {
			button.setAttribute('aria-selected', String(button.dataset.tab === name));
		}
		const pane = $('pane');
		pane.scrollTop = 0;
		if (name === 'trips') pane.replaceChildren(...tripsPane());
		if (name === 'today') pane.replaceChildren(...todayPane());
		if (name === 'favs') pane.replaceChildren(...favsPane());
		if (name === 'stats') pane.replaceChildren(...statsPane());
		if (name === 'unplaced') pane.replaceChildren(...unplacedPane());
		if (name === 'results') pane.replaceChildren(...resultsPane());
	}

	function tripsPane() {
		if (!state.trips.length) return [el('p', { className: 'empty', textContent: 'No trips found yet.' })];
		const byId = new Map([...state.items, ...state.unplaced].map((i) => [i.id, i]));
		const out = [];
		let year = null;
		for (const trip of [...state.trips].reverse()) {
			const y = trip.start ? trip.start.slice(0, 4) : 'No date';
			if (y !== year) { out.push(el('h3', { textContent: y })); year = y; }
			const cover = byId.get(trip.cover);
			const days = trip.start ? Math.round((Date.parse(trip.end.slice(0, 10)) - Date.parse(trip.start.slice(0, 10))) / 86400000) + 1 : 0;
			const list = tripItems(trip);
			const onMap = list.filter((i) => i.lat != null);
			// A trip folder: where its place came from, or that it has none yet.
			const where = trip.folder
				? (trip.place ? `Trip folder · ${trip.place}` : 'Trip folder · no place found: name it with #trip=City')
				: trip.countries.join(', ');
			out.push(el('button', {
				type: 'button', className: `card${trip.folder ? ' folder-trip' : ''}`, dataset: { trip: trip.id },
				title: trip.folder || '',
				on: { click: () => (onMap.length
					? setFilter({ label: `Trip: ${trip.name}`, ids: new Set(onMap.map((i) => i.id)), trip: trip.id })
					: openLightbox(list, 0)) }
			}, [
				cover ? thumbImg(cover) : el('img'),
				el('div', {}, [
					el('strong', { textContent: trip.name }),
					el('span', { textContent: trip.start ? `${dateFmt.format(new Date(trip.start.slice(0, 10)))} · ${days} day${days > 1 ? 's' : ''}` : 'No date' }),
					el('span', { textContent: `${where} · ${mediaCount(list)}` })
				])
			]));
		}
		return out;
	}

	function itemCard(item, list, index) {
		return el('button', { type: 'button', className: 'card', on: { click: () => openLightbox(list, index) } }, [
			thumbImg(item),
			el('div', {}, [
				el('strong', { textContent: `${note(item).fav ? '★ ' : ''}${placeOf(item)}` }),
				el('span', { textContent: day(item) }),
				caption(item)
					? el('span', { className: 'cap', textContent: caption(item) })
					: el('span', { textContent: `${item.folder}/${item.file}` })
			])
		]);
	}

	// Photos and videos without a location: by folder, oldest first, to look at in the viewer.
	function unplacedPane() {
		const list = state.unplaced;
		if (!list.length) return [el('p', { className: 'empty', textContent: 'Every photo and video has a location.' })];
		const out = [
			el('p', { className: 'muted hint', textContent: `${mediaCount(list)} without a location (no GPS in the file), so not on the map. They are shown here to look at.` }),
			el('div', {}, [
				el('button', { type: 'button', className: 'chip', textContent: 'Slideshow',
					on: { click: () => { openLightbox(list, 0); toggleSlideshow(); } } })
			])
		];
		const byFolder = new Map();
		list.forEach((item, index) => {
			const key = item.folder || '(top folder)';
			if (!byFolder.has(key)) byFolder.set(key, []);
			byFolder.get(key).push([item, index]);
		});
		for (const [folder, entries] of [...byFolder].sort((a, b) => a[0].localeCompare(b[0]))) {
			out.push(el('h3', { textContent: `${folder} · ${mediaCount(entries.map(([item]) => item))}` }));
			for (const [item, index] of entries) {
				// The folder is in the heading: the card shows the date and the file name.
				out.push(el('button', { type: 'button', className: 'card', on: { click: () => openLightbox(list, index) } }, [
					thumbImg(item),
					el('div', {}, [
						el('strong', { textContent: `${note(item).fav ? '★ ' : ''}${day(item)}${item.taken ? ` ${item.taken.slice(11, 16)}` : ''}` }),
						el('span', { textContent: item.file }),
						caption(item) ? el('span', { className: 'cap', textContent: caption(item) }) : el('span', { textContent: item.camera || '' })
					])
				]));
			}
		}
		return out;
	}

	function favsPane() {
		if (!state.notesOn) {
			return [el('p', { className: 'empty', textContent: 'Favourites and captions could not be loaded.' })];
		}
		const everything = [...state.items, ...state.unplaced];
		const favs = everything.filter((i) => note(i).fav);
		const captioned = everything.filter((i) => caption(i) && !note(i).fav);
		if (!favs.length && !captioned.length) {
			return [el('p', { className: 'empty', textContent: 'Star photos in the viewer, or press F there, to collect them here. Captions you write show up here too.' })];
		}
		const out = [];
		if (favs.length) {
			out.push(el('div', {}, [
				el('button', { type: 'button', className: 'chip', textContent: 'Show on map',
					on: { click: () => setFilter({ label: 'Favourites', ids: new Set(favs.map((i) => i.id)) }) } }),
				el('button', { type: 'button', className: 'chip', textContent: 'Slideshow',
					on: { click: () => { openLightbox(favs, 0); toggleSlideshow(); } } })
			]));
			out.push(el('h3', { textContent: `${favs.length} favourite${favs.length === 1 ? '' : 's'}` }));
			favs.forEach((item, i) => out.push(itemCard(item, favs, i)));
		}
		if (captioned.length) {
			out.push(el('h3', { textContent: 'With a caption' }));
			captioned.forEach((item, i) => out.push(itemCard(item, captioned, i)));
		}
		return out;
	}

	function markActiveTrip() {
		for (const card of document.querySelectorAll('.card[data-trip]')) {
			card.classList.toggle('active', card.dataset.trip === state.filter?.trip);
		}
	}

	function todayPane() {
		const now = new Date();
		const md = (d) => d.toISOString().slice(5, 10);
		let match = [];
		let note = '';
		for (let offset = 0; offset <= 7 && !match.length; offset++) {
			const days = offset === 0 ? [0] : [-offset, offset];
			const keys = days.map((d) => md(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + d))));
			match = state.items.filter((i) => i.taken && keys.includes(i.taken.slice(5, 10)));
			if (match.length && offset) note = `Nothing from ${dateFmt.format(now).replace(/ \d{4}$/, '')}; these are from ${offset} day${offset > 1 ? 's' : ''} away.`;
		}
		if (!match.length) return [el('p', { className: 'empty', textContent: 'No photos from around this date in other years.' })];
		const out = [];
		if (note) out.push(el('p', { className: 'empty', textContent: note }));
		out.push(el('button', {
			type: 'button', className: 'chip', textContent: `Show all ${match.length} on the map`,
			on: { click: () => setFilter({ label: 'On this day', ids: new Set(match.map((i) => i.id)) }) }
		}));
		const byYear = new Map();
		for (const item of match.sort(byDate)) {
			const y = item.taken.slice(0, 4);
			if (!byYear.has(y)) byYear.set(y, []);
			byYear.get(y).push(item);
		}
		for (const [y, list] of [...byYear.entries()].reverse()) {
			const ago = now.getFullYear() - Number(y);
			out.push(el('div', { className: 'year-row' }, [
				el('h4', {}, [`${y}`, el('small', { textContent: `${ago} year${ago === 1 ? '' : 's'} ago · ${placeOf(list[0])}` })]),
				el('div', { className: 'thumbs' }, list.slice(0, 12).map((item, i) =>
					el('button', { type: 'button', title: day(item), on: { click: () => openLightbox(list, i) } }, thumbImg(item, day(item)))))
			]));
		}
		return out;
	}

	function barList(entries, onPick) {
		const max = Math.max(...entries.map(([, n]) => n));
		return el('div', { className: 'barlist' }, entries.map(([label, n, extra]) => {
			const fill = el('i', { className: 'fill' });
			fill.style.width = `${(n / max) * 100}%`;
			return el('button', { type: 'button', on: { click: () => onPick(label, extra) } }, [
				fill, el('span', { textContent: label }), el('span', { className: 'n', textContent: numFmt.format(n) })
			]);
		}));
	}

	function statsPane() {
		const items = state.items;
		const count = (key) => {
			const m = new Map();
			for (const i of items) if (i[key]) m.set(i[key], (m.get(i[key]) || 0) + 1);
			return [...m.entries()].sort((a, b) => b[1] - a[1]);
		};
		const countries = count('country');
		const places = count('place');
		const years = count('year').sort((a, b) => a[0] - b[0]);
		const codes = new Map(items.map((i) => [i.country, i.countryCode]));
		// The label is plural ("photos"); one of a kind drops the s ("1 trip", "1 country").
		const kpi = (n, label) => el('div', { className: 'kpi' }, [el('b', { textContent: numFmt.format(n) }),
			el('span', { textContent: n === 1 ? label.replace(/ies$/, 'y').replace(/s$/, '') : label })]);
		const first = items.find((i) => i.taken);
		const last = [...items].reverse().find((i) => i.taken);
		return [
			el('div', { className: 'kpis' }, [
				kpi(items.filter((i) => i.type === 'photo').length, 'photos'),
				kpi(items.filter((i) => i.type === 'video').length, 'videos'),
				kpi(countries.length, 'countries'),
				kpi(places.length, 'places'),
				kpi(state.trips.length, 'trips'),
				kpi(first && last ? Number(last.taken.slice(0, 4)) - Number(first.taken.slice(0, 4)) + 1 : 0, 'years'),
				...(state.notesOn ? [kpi(items.filter((i) => note(i).fav).length, 'favourites'), kpi(items.filter((i) => caption(i)).length, 'captions')] : [])
			]),
			el('h3', { textContent: 'Countries' }),
			barList(countries.map(([c, n]) => [`${flag(codes.get(c))} ${c}`.trim(), n, c]), (_, c) =>
				setFilter({ label: `Country: ${c}`, ids: new Set(items.filter((i) => i.country === c).map((i) => i.id)) })),
			el('h3', { textContent: 'Per year' }),
			barList(years.map(([y, n]) => [String(y), n]), (y) => {
				const a = state.months.findIndex((k) => k.startsWith(y));
				const b = state.months.findLastIndex((k) => k.startsWith(y));
				if (a >= 0) setRange(a, b);
			}),
			el('h3', { textContent: 'Most photographed places' }),
			barList(places.slice(0, 15).map(([p, n]) => [p, n]), (p) =>
				setFilter({ label: `Place: ${p}`, ids: new Set(items.filter((i) => i.place === p).map((i) => i.id)) }))
		];
	}

	let lastResults = [];
	let lastQuery = '';
	function resultsPane() {
		if (!lastResults.length) return [el('p', { className: 'empty', textContent: `Nothing found for “${lastQuery}”.` })];
		const out = [el('h3', { textContent: `${numFmt.format(lastResults.length)} results` })];
		lastResults.slice(0, 200).forEach((item, i) => out.push(itemCard(item, lastResults, i)));
		if (lastResults.length > 200) out.push(el('p', { className: 'empty', textContent: 'Showing the first 200 here; all of them are on the map.' }));
		return out;
	}

	function search(term) {
		const query = term.trim().toLowerCase();
		const tab = document.querySelector('[data-tab="results"]');
		if (!query) {
			tab.hidden = true;
			if (state.filter?.search) setFilter(null);
			showTab('trips');
			return;
		}
		lastQuery = term.trim();
		lastResults = state.items.filter((i) =>
			[i.place, i.country, i.folder, i.file, i.taken, i.camera, caption(i)].join(' ').toLowerCase().includes(query));
		tab.hidden = false;
		showTab('results');
		setFilter({ label: `Search: ${lastQuery}`, ids: new Set(lastResults.map((i) => i.id)), search: true });
	}

	// ---------- lightbox ----------

	const lb = { list: [], index: 0, timer: null };

	function openLightbox(list, index) {
		if (!list.length) return;
		lb.list = list;
		$('lightbox').hidden = false;
		document.body.style.overflow = 'hidden';
		showSlide(Math.max(0, index));
		$('lbClose').focus();
	}

	function closeLightbox() {
		flushCaption();
		captionItem = null;
		stopSlideshow();
		$('lightbox').hidden = true;
		$('lbStage').replaceChildren();
		document.body.style.overflow = '';
	}

	function showSlide(index) {
		const list = lb.list;
		lb.index = (index + list.length) % list.length;
		const item = list[lb.index];
		const image = media(item.image);
		const video = media(item.video);
		let node;
		if (video) {
			node = el('video', { controls: true, autoplay: !lb.timer, playsInline: true, poster: image, preload: 'metadata' },
				el('source', { src: video, type: 'video/mp4' }));
		} else {
			node = el('img', { src: image, alt: placeOf(item) });
		}
		$('lbStage').replaceChildren(node);
		$('lbTitle').textContent = placeOf(item);
		$('lbMap').hidden = item.lat == null;
		const time = item.taken ? item.taken.slice(11, 16) : '';
		$('lbMeta').textContent = [day(item) + (time ? ` ${time}` : ''), `${item.folder}/${item.file}`, item.camera].filter(Boolean).join('  ·  ');
		$('lbCount').textContent = `${lb.index + 1} / ${numFmt.format(list.length)}`;
		showFavState(item);
		showCaption(item);
		drawStrip();
		const next = list[(lb.index + 1) % list.length];
		if (next && media(next.image)) new Image().src = media(next.image);
	}

	function showFavState(item) {
		const button = $('lbFav');
		button.hidden = !state.notesOn;
		const fav = Boolean(note(item).fav);
		button.setAttribute('aria-pressed', String(fav));
		button.textContent = fav ? '★ Favourite' : '☆ Favourite';
	}

	let captionTimer = null;
	let captionItem = null;
	function showCaption(item) {
		flushCaption();
		captionItem = item;
		const box = $('lbCaption');
		box.hidden = !state.notesOn;
		box.value = caption(item);
		sizeCaption();
		$('lbCaptionText').hidden = state.notesOn || !caption(item);
		$('lbCaptionText').textContent = caption(item);
		$('lbSaved').textContent = '';
	}

	function sizeCaption() {
		const box = $('lbCaption');
		box.style.height = 'auto';
		box.style.height = `${Math.min(box.scrollHeight + 2, 120)}px`;
	}

	// Save the caption shortly after typing stops, and right away when leaving the photo.
	function flushCaption() {
		clearTimeout(captionTimer);
		captionTimer = null;
		const item = captionItem;
		if (!item || !state.notesOn) return;
		const text = $('lbCaption').value.trim().slice(0, 500);
		if (text === caption(item)) return;
		saveNote(item, { caption: text }).then((ok) => {
			flashSaved(ok ? 'Saved' : 'Not saved');
			if (currentTab === 'favs') showTab('favs');
		});
	}

	let savedTimer = null;
	function flashSaved(text) {
		$('lbSaved').textContent = text;
		clearTimeout(savedTimer);
		savedTimer = setTimeout(() => { $('lbSaved').textContent = ''; }, 1800);
	}

	function drawStrip() {
		const start = Math.max(0, lb.index - 15);
		const slice = lb.list.slice(start, start + 31);
		const strip = $('lbStrip');
		strip.replaceChildren(...slice.map((item, i) => el('button', {
			type: 'button', className: start + i === lb.index ? 'on' : '', title: day(item),
			on: { click: () => showSlide(start + i) }
		}, thumbImg(item))));
		strip.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
	}

	function toggleSlideshow() {
		if (lb.timer) return stopSlideshow();
		$('lbPlay').textContent = 'Pause';
		lb.timer = setInterval(() => {
			if (document.activeElement !== $('lbCaption')) showSlide(lb.index + 1);
		}, 3500);
	}

	function stopSlideshow() {
		clearInterval(lb.timer);
		lb.timer = null;
		$('lbPlay').textContent = 'Slideshow';
	}

	function showOnMap() {
		const item = lb.list[lb.index];
		closeLightbox();
		const marker = markers.get(item.id);
		if (marker && cluster.hasLayer(marker)) {
			cluster.zoomToShowLayer(marker, () => marker.openTooltip());
		} else {
			map.setView([item.lat, item.lng], 16);
		}
	}

	// ---------- start ----------

	function wire() {
		for (const button of document.querySelectorAll('.tabs button')) {
			button.addEventListener('click', () => showTab(button.dataset.tab));
		}
		$('search').addEventListener('submit', (e) => { e.preventDefault(); search(e.target.querySelector('input').value); });
		$('search').querySelector('input').addEventListener('search', (e) => { if (!e.target.value) search(''); });
		$('clearFilter').addEventListener('click', () => {
			$('search').querySelector('input').value = '';
			document.querySelector('[data-tab="results"]').hidden = true;
			if (currentTab === 'results') showTab('trips');
			setFilter(null);
		});
		$('collapse').addEventListener('click', () => { $('side').classList.add('closed'); $('expand').hidden = false; });
		$('expand').addEventListener('click', () => { $('side').classList.remove('closed'); $('expand').hidden = true; });
		$('heatBtn').addEventListener('click', () => setTool('heatBtn', !state.heat));
		$('routeBtn').addEventListener('click', () => setTool('routeBtn', !state.route));
		$('viewBtn').addEventListener('click', () => { openLightbox([...state.visible].sort(byDate), 0); toggleSlideshow(); });

		$('lbClose').addEventListener('click', closeLightbox);
		$('lbPrev').addEventListener('click', () => showSlide(lb.index - 1));
		$('lbNext').addEventListener('click', () => showSlide(lb.index + 1));
		$('lbPlay').addEventListener('click', toggleSlideshow);
		$('lbMap').addEventListener('click', showOnMap);
		$('lbFav').addEventListener('click', () => toggleFav(lb.list[lb.index]));
		$('lbCaption').addEventListener('input', () => {
			sizeCaption();
			clearTimeout(captionTimer);
			captionTimer = setTimeout(flushCaption, 900);
		});
		$('lbCaption').addEventListener('blur', flushCaption);
		document.addEventListener('keydown', (e) => {
			if ($('lightbox').hidden) return;
			if (e.target === $('lbCaption')) {
				if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); flushCaption(); e.target.blur(); }
				return;
			}
			if (e.key === 'Escape') closeLightbox();
			else if (e.key === 'f' || e.key === 'F') toggleFav(lb.list[lb.index]);
			else if (e.key === 'ArrowRight') showSlide(lb.index + 1);
			else if (e.key === 'ArrowLeft') showSlide(lb.index - 1);
			else if (e.key === ' ' && e.target.tagName !== 'VIDEO') { e.preventDefault(); toggleSlideshow(); }
		});
		let touchX = null;
		$('lbStage').addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
		$('lbStage').addEventListener('touchend', (e) => {
			if (touchX === null) return;
			const dx = e.changedTouches[0].clientX - touchX;
			if (Math.abs(dx) > 50) showSlide(lb.index + (dx < 0 ? 1 : -1));
			touchX = null;
		});
	}

	async function loadNotes() {
		try {
			const response = await fetch('/api/notes', { cache: 'no-store' });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const notes = await response.json();
			state.notes = notes && typeof notes === 'object' && !Array.isArray(notes) ? notes : {};
			state.notesOn = true;
		} catch {
			state.notesOn = false;   // plain static server: favourites and captions are read-only
		}
	}

	// ---------- the opening: a turning globe that dives to the photos ----------

	// Once per start of the app; a reload after loading new photos goes straight to the map.
	function introWanted() {
		try {
			if (sessionStorage.getItem('pm-intro')) return false;
			sessionStorage.setItem('pm-intro', '1');
		} catch {
			// no storage: play it
		}
		return true;
	}

	// Where the photos are: the middle of the busiest area (the median), so one far-away photo
	// does not pull the globe into the sea.
	function centreOf(points) {
		if (!points.length) return { lat: 48, lng: 8 };
		const mid = (list) => {
			const sorted = [...list].sort((x, y) => x - y);
			return sorted[Math.floor(sorted.length / 2)];
		};
		return { lat: mid(points.map((p) => p.lat)), lng: mid(points.map((p) => p.lng)) };
	}

	async function intro(points) {
		const c = centreOf(points);
		map.setView([c.lat, c.lng], 4, { animate: false });
		if (introWanted() && window.photoGlobe) await window.photoGlobe.play(c);
	}

	// ---------- while loading: dots where the new photos are, before their pictures are made ----------

	let previewLayer = null;
	let earlyShown = false;

	async function showEarly() {
		if (earlyShown) return;
		earlyShown = true;
		let points = [];
		try {
			const response = await fetch('/api/import/preview', { cache: 'no-store' });
			if (response.ok) points = (await response.json()).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
		} catch {
			// no dots then
		}
		const all = [...state.items, ...points];
		if (!introDone) {
			introDone = true;
			await intro(all);
		}
		if (points.length) {
			previewLayer = L.layerGroup(points.map((p) => L.circleMarker([p.lat, p.lng], {
				radius: 5, weight: 1.5, color: '#fff', fillColor: '#f5b14c', fillOpacity: 0.9, className: 'preview-dot'
			}))).addTo(map);
			const bounds = L.latLngBounds(all.map((p) => [p.lat, p.lng]));
			map.flyToBounds(bounds, { ...fitPadding(), maxZoom: 14, duration: 1.8 });
			$('summary').textContent = `${numFmt.format(points.length)} new place${points.length === 1 ? '' : 's'} found, loading…`;
			if (!state.items.length) {
				$('pane').replaceChildren(el('div', { className: 'empty' }, [
					el('p', { textContent: 'The photos are being loaded. The dots show where they were taken; the pictures follow when loading is done.' })
				]));
			}
		}
	}

	let introDone = false;
	window.photoMap = { showEarly };

	async function init() {
		buildMap();
		wire();
		const library = window.photoLibrary;
		$('settingsBtn').addEventListener('click', () => library && library.openSettings());
		$('importBtn').addEventListener('click', () => library && library.openImport());
		try {
			const response = await fetch('/api/photos', { cache: 'no-cache' });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const data = await response.json();
			const list = Array.isArray(data) ? data : data.items || [];
			state.items = list
				.map((item) => ({ ...item, lat: Number(item.lat), lng: Number(item.lng) }))
				.filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng))
				.sort(byDate);
			state.trips = Array.isArray(data.trips) ? data.trips : [];
			state.unplaced = (Array.isArray(data.unplaced) ? data.unplaced : []).sort(byDate);
			const tab = document.querySelector('[data-tab="unplaced"]');
			tab.hidden = !state.unplaced.length;
			tab.textContent = `No location (${numFmt.format(state.unplaced.length)})`;
			await loadNotes();
		} catch (err) {
			console.error('Could not load /api/photos:', err);
			$('summary').textContent = 'Could not reach the photomaps server.';
			map.setView([50.85, 4.35], 5);
			return;
		}
		// An import that is running shows its loading screen first; the globe comes when the map opens.
		const importing = library ? await library.checkImport() : false;
		if (state.items.length) {
			buildTimeline();
			showTab('trips');
		}
		if (importing) {
			if (state.items.length) render();
			return;
		}
		// First time (nothing on the map yet): the globe waits until the photos are found.
		if (!introDone && state.items.length) {
			introDone = true;
			await intro(state.items);
		}
		if (!state.items.length) {
			map.setView([30, 10], 3);
			$('summary').textContent = 'No photos on the map yet.';
			// Has an import run before? Then say why the map is empty instead of starting over.
			const last = await fetch('/api/settings', { cache: 'no-cache' })
				.then((r) => (r.ok ? r.json() : null)).then((d) => d && d.lastImport, () => null);
			const reason = last && library ? library.emptyReason(last) : '';
			$('pane').replaceChildren(el('div', { className: 'empty' }, [
				reason ? el('p', { className: 'empty-reason', textContent: reason }) : null,
				state.unplaced.length ? el('button', { type: 'button', className: 'btn', textContent: `Look at the ${mediaCount(state.unplaced)} without a location`,
					on: { click: () => showTab('unplaced') } }) : null,
				// The Windows app starts from a disk; the server (a Mac, a NAS) usually from folders it can already see.
				...(window.photomaps ? [
					el('p', { textContent: 'Copy the photos and videos from a disk, and every one with a location shows up here.' }),
					el('button', { type: 'button', className: 'btn primary', textContent: '＋ Import a disk', on: { click: () => library && library.openImport() } }),
					el('button', { type: 'button', className: 'btn link', textContent: 'Or choose folders on this computer', on: { click: () => library && library.openSettings() } })
				] : [
					el('p', { textContent: 'Choose the folders with your photos and videos, and they show up here.' }),
					el('button', { type: 'button', className: 'btn primary', textContent: 'Choose folders', on: { click: () => library && library.openSettings() } }),
					el('button', { type: 'button', className: 'btn link', textContent: 'Or import a disk', on: { click: () => library && library.openImport() } })
				]),
				reason && library ? library.dataFolderButton() : null
			]));
			// First visit: straight to importing a disk (Windows app) or to choosing folders (server).
			if (library && !last) {
				if (window.photomaps) library.openImport({ welcome: true });
				else library.openSettings({ welcome: true });
			}
			return;
		}
		render({ fit: true, fly: true });
	}

	init();
})();
